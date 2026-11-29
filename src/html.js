import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_EXCLUDE_IMAGE_PATTERNS = [/\.svg(?:[?#]|$)/i];
const INVALID_URL_SCHEME_RE = /^(?:data|blob|javascript|mailto|tel):/i;
const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/**
 * Decodes common named and numeric HTML entities.
 *
 * @param {string} str
 * @returns {string}
 */
export function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;|&#x27;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}

/**
 * Parses HTML tag attributes into a lowercased key-value record.
 *
 * @param {string} attrText
 * @returns {Record<string, string>}
 */
function parseHtmlAttributes(attrText) {
  /** @type {Record<string, string>} */
  const attrs = {};
  if (!attrText) return attrs;

  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrText)) !== null) {
    const name = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

/**
 * Strips tags and collapses whitespace for plain text extraction.
 *
 * @param {string} htmlFragment
 * @returns {string}
 */
function stripHtmlTags(htmlFragment) {
  return decodeHtmlEntities(htmlFragment.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Reads the `content` attribute of the first `<meta>` matching a `property` or `name`.
 *
 * @param {string} html
 * @param {string} metaKey
 * @returns {string | undefined}
 */
function extractMetaContent(html, metaKey) {
  const target = metaKey.toLowerCase();
  const metaRe = /<meta\b([^>]*)>/gi;
  let match;
  while ((match = metaRe.exec(html)) !== null) {
    const attrs = parseHtmlAttributes(match[1]);
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key === target && attrs.content) {
      const val = attrs.content.trim();
      if (val) return val;
    }
  }
  return undefined;
}

/**
 * Compiles a `titleCleanupRegex` option into an array of `RegExp` instances.
 *
 * @param {RegExp | string | Array<RegExp | string> | undefined} input
 * @returns {RegExp[]}
 */
function compileCleanupRegexes(input) {
  if (!input) return [];
  const list = Array.isArray(input) ? input : [input];
  /** @type {RegExp[]} */
  const compiled = [];

  for (const item of list) {
    if (item instanceof RegExp) {
      compiled.push(new RegExp(item.source, item.flags.replace(/g/g, '')));
    } else if (typeof item === 'string' && item) {
      const literalMatch = item.match(/^\/(.+)\/([a-z]*)$/i);
      if (literalMatch) {
        try {
          compiled.push(new RegExp(literalMatch[1], literalMatch[2].replace(/g/g, '')));
          continue;
        } catch {
          // Fall back to literal escaped regex below
        }
      }
      const escaped = item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      compiled.push(new RegExp(escaped, 'i'));
    }
  }

  return compiled;
}

/**
 * Extracts a clean semantic title from HTML (`<h1>`, then `<title>`, then `og:title`),
 * applying optional `titleCleanupRegex` patterns to `<title>` and `og:title`.
 *
 * @param {string} html
 * @param {{ titleCleanupRegex?: RegExp | string | Array<RegExp | string> }} [options]
 * @returns {string | undefined}
 */
export function extractPageTitle(html, options = {}) {
  if (!html) return undefined;
  const cleanups = compileCleanupRegexes(options.titleCleanupRegex);

  const applyCleanup = (text) => {
    let result = text;
    for (const re of cleanups) {
      result = result.replace(re, '');
    }
    return result.trim();
  };

  const h1Match = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) {
    const clean = stripHtmlTags(h1Match[1]);
    if (clean) return clean;
  }

  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const clean = applyCleanup(stripHtmlTags(titleMatch[1]));
    if (clean) return clean;
  }

  const ogTitle = extractMetaContent(html, 'og:title');
  if (ogTitle) {
    const clean = applyCleanup(ogTitle);
    if (clean) return clean;
  }

  return undefined;
}

/**
 * Extracts an authentic ISO `lastmod` timestamp from built HTML, prioritizing:
 * 1. `<meta property="article:modified_time">`
 * 2. `<meta property="article:published_time">`
 * 3. Latest `<time datetime="...">`
 *
 * @param {string} html
 * @returns {string | undefined}
 */
export function extractLastModFromHtml(html) {
  if (!html || typeof html !== 'string') return undefined;

  for (const metaKey of ['article:modified_time', 'article:published_time']) {
    const content = extractMetaContent(html, metaKey);
    if (content) {
      const parsed = new Date(content);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed.toISOString();
      }
    }
  }

  const timeRe = /<time\b([^>]*)>/gi;
  let maxMs = 0;
  let match;
  while ((match = timeRe.exec(html)) !== null) {
    const attrs = parseHtmlAttributes(match[1]);
    if (!attrs.datetime) continue;
    const ms = Date.parse(attrs.datetime);
    if (!Number.isNaN(ms) && ms > maxMs) {
      maxMs = ms;
    }
  }

  return maxMs > 0 ? new Date(maxMs).toISOString() : undefined;
}

/**
 * Parses a single simple selector (`tag`, `.class`, `#id`, `tag.class`, `tag#id`, `[attr]`).
 *
 * @param {string} selector
 * @returns {(tagName: string, attrs: Record<string, string>) => boolean}
 */
function compileSimpleSelector(selector) {
  const trimmed = selector.trim();
  const attrMatch = trimmed.match(/^([a-z0-9-]+)?\[([a-z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/i);
  if (attrMatch) {
    const expectedTag = attrMatch[1]?.toLowerCase();
    const attrName = attrMatch[2].toLowerCase();
    const attrVal = attrMatch[3];
    return (tagName, attrs) => {
      if (expectedTag && tagName !== expectedTag) return false;
      if (!(attrName in attrs)) return false;
      return attrVal === undefined || attrs[attrName] === attrVal;
    };
  }

  const partsMatch = trimmed.match(/^([a-z0-9-]+)?(?:#([a-z0-9_-]+)|\.([a-z0-9_-]+))?$/i);
  if (!partsMatch) {
    return () => false;
  }

  const expectedTag = partsMatch[1]?.toLowerCase();
  const expectedId = partsMatch[2];
  const expectedClass = partsMatch[3];

  return (tagName, attrs) => {
    if (expectedTag && tagName !== expectedTag) return false;
    if (expectedId && attrs.id !== expectedId) return false;
    if (expectedClass) {
      const classes = (attrs.class || '').split(/\s+/).filter(Boolean);
      if (!classes.includes(expectedClass)) return false;
    }
    return Boolean(expectedTag || expectedId || expectedClass);
  };
}

/**
 * Strips non-content blocks (`<!--...-->`, `<script>`, `<style>`, `<noscript>`)
 * so regex/tag scanning operates only on rendered markup.
 *
 * @param {string} html
 * @returns {string}
 */
function stripNoiseBlocks(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '');
}

/**
 * Extracts balanced outer HTML blocks matching `predicate(tagName, attrs)`.
 *
 * @param {string} markup
 * @param {(tagName: string, attrs: Record<string, string>) => boolean} predicate
 * @returns {Array<{ html: string, start: number, end: number }>}
 */
function extractBalancedBlocks(markup, predicate) {
  /** @type {Array<{ html: string, start: number, end: number }>} */
  const blocks = [];
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;

  let match;
  while ((match = tagRe.exec(markup)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2].toLowerCase();
    const attrText = match[3] || '';
    const isSelfClosing = VOID_HTML_TAGS.has(tagName) || /\/\s*$/.test(attrText);

    if (isClosing) continue;

    const attrs = parseHtmlAttributes(attrText);
    if (!predicate(tagName, attrs)) continue;

    const blockStart = match.index;
    if (isSelfClosing) {
      const blockEnd = tagRe.lastIndex;
      blocks.push({ html: markup.slice(blockStart, blockEnd), start: blockStart, end: blockEnd });
      continue;
    }

    let depth = 1;
    let blockEnd = markup.length;
    let innerMatch;
    while ((innerMatch = tagRe.exec(markup)) !== null) {
      const innerClosing = innerMatch[1] === '/';
      const innerTag = innerMatch[2].toLowerCase();
      if (innerTag !== tagName) continue;

      const innerSelfClosing =
        VOID_HTML_TAGS.has(innerTag) || /\/\s*$/.test(innerMatch[3] || '');
      if (innerSelfClosing && !innerClosing) continue;

      depth += innerClosing ? -1 : 1;
      if (depth === 0) {
        blockEnd = tagRe.lastIndex;
        break;
      }
    }

    blocks.push({ html: markup.slice(blockStart, blockEnd), start: blockStart, end: blockEnd });
  }

  return blocks;
}

/**
 * Removes matching balanced chrome blocks (`<header>`, `<nav>`, `<footer>`, `<aside>`)
 * when falling back to body-level scanning.
 *
 * @param {string} markup
 * @returns {string}
 */
function stripPageChrome(markup) {
  const chromeTags = new Set(['header', 'nav', 'footer', 'aside']);
  const blocks = extractBalancedBlocks(markup, (tag) => chromeTags.has(tag));
  if (blocks.length === 0) return markup;

  let out = '';
  let cursor = 0;
  for (const b of blocks) {
    if (b.start >= cursor) {
      out += markup.slice(cursor, b.start);
      cursor = b.end;
    }
  }
  out += markup.slice(cursor);
  return out;
}

/**
 * Resolves content HTML regions based on `contentSelector` (or `<article>` -> `<main>` -> `<body>` fallback).
 *
 * @param {string} html
 * @param {string | string[] | undefined} contentSelector
 * @returns {string[]}
 */
function extractContentRegions(html, contentSelector) {
  const cleanHtml = stripNoiseBlocks(html);

  if (contentSelector !== undefined && contentSelector !== null) {
    const rawSelectors = Array.isArray(contentSelector)
      ? contentSelector
      : String(contentSelector).split(',');
    const predicates = rawSelectors
      .map((s) => s.trim())
      .filter(Boolean)
      .map(compileSimpleSelector);

    if (predicates.length === 0) return [stripPageChrome(cleanHtml)];

    const blocks = extractBalancedBlocks(cleanHtml, (tagName, attrs) =>
      predicates.some((pred) => pred(tagName, attrs))
    );
    return blocks.map((b) => b.html);
  }

  const articleBlocks = extractBalancedBlocks(cleanHtml, (tag) => tag === 'article');
  if (articleBlocks.length > 0) return articleBlocks.map((b) => b.html);

  const mainBlocks = extractBalancedBlocks(cleanHtml, (tag) => tag === 'main');
  if (mainBlocks.length > 0) return mainBlocks.map((b) => b.html);

  const bodyBlocks = extractBalancedBlocks(cleanHtml, (tag) => tag === 'body');
  const target = bodyBlocks.length > 0 ? bodyBlocks[0].html : cleanHtml;
  return [stripPageChrome(target)];
}

/**
 * Resolves a raw image URL against `pageUrl`, preserving root-relative paths when
 * `pageUrl` itself has no origin.
 *
 * @param {string} rawUrl
 * @param {string} pageUrl
 * @returns {string | undefined}
 */
function resolveImageUrl(rawUrl, pageUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('#') || INVALID_URL_SCHEME_RE.test(trimmed)) {
    return undefined;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith('//')) {
    try {
      const base = new URL(pageUrl);
      return `${base.protocol}${trimmed}`;
    } catch {
      return `https:${trimmed}`;
    }
  }

  try {
    const base = new URL(pageUrl);
    return new URL(trimmed, base).href;
  } catch {
    try {
      const dummy = new URL(pageUrl.startsWith('/') ? pageUrl : `/${pageUrl}`, 'https://relative.invalid');
      const resolved = new URL(trimmed, dummy);
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return trimmed;
    }
  }
}

/**
 * Compiles user or default `excludeImagePatterns` into matcher functions.
 *
 * @param {Array<RegExp | string> | undefined} patterns
 * @returns {Array<(url: string) => boolean>}
 */
function compileExcludeMatchers(patterns) {
  const list = patterns === undefined ? DEFAULT_EXCLUDE_IMAGE_PATTERNS : patterns;
  /** @type {Array<(url: string) => boolean>} */
  const matchers = [];

  for (const pattern of list) {
    if (pattern instanceof RegExp) {
      matchers.push((url) => {
        pattern.lastIndex = 0;
        return pattern.test(url);
      });
    } else if (typeof pattern === 'string' && pattern.length > 0) {
      const lower = pattern.toLowerCase();
      matchers.push((url) => url.toLowerCase().includes(lower));
    }
  }

  return matchers;
}

/**
 * Extracts image entries from `<script type="application/ld+json">` blocks.
 *
 * @param {string} html
 * @returns {Array<{ url: string, title?: string, caption?: string, license?: string, geoLocation?: string }>}
 */
function extractJsonLdImages(html) {
  /** @type {Array<{ url: string, title?: string, caption?: string, license?: string, geoLocation?: string }>} */
  const results = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

  const extractUrlField = (val) => {
    if (typeof val === 'string') return val.trim();
    if (val && typeof val === 'object') {
      return (val.contentUrl || val.url || val['@id'] || '').trim() || undefined;
    }
    return undefined;
  };

  const hasImageObjectType = (typeField) => {
    if (!typeField) return false;
    const types = Array.isArray(typeField) ? typeField : [typeField];
    return types.some((t) => typeof t === 'string' && t.toLowerCase() === 'imageobject');
  };

  const pushImageObj = (obj, fallbackTitle) => {
    if (!obj) return;
    if (typeof obj === 'string') {
      results.push({ url: obj, ...(fallbackTitle ? { title: fallbackTitle } : {}) });
      return;
    }
    if (typeof obj !== 'object') return;

    const url = extractUrlField(obj.contentUrl) || extractUrlField(obj.url);
    if (!url) return;

    const title =
      (typeof obj.name === 'string' && obj.name.trim()) ||
      (typeof obj.headline === 'string' && obj.headline.trim()) ||
      fallbackTitle;
    const caption =
      (typeof obj.caption === 'string' && obj.caption.trim()) ||
      (typeof obj.description === 'string' && obj.description.trim()) ||
      undefined;
    const license = extractUrlField(obj.license);
    const geoLocation =
      typeof obj.contentLocation === 'string'
        ? obj.contentLocation.trim() || undefined
        : typeof obj.contentLocation?.name === 'string'
          ? obj.contentLocation.name.trim() || undefined
          : undefined;

    results.push({
      url,
      ...(title ? { title } : {}),
      ...(caption ? { caption } : {}),
      ...(license ? { license } : {}),
      ...(geoLocation ? { geoLocation } : {}),
    });
  };

  const walkJson = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walkJson(item);
      return;
    }

    if (hasImageObjectType(node['@type'])) {
      pushImageObj(node);
    }

    if (node.image !== undefined) {
      const fallbackTitle =
        (typeof node.headline === 'string' && node.headline.trim()) ||
        (typeof node.name === 'string' && node.name.trim()) ||
        undefined;
      const imageList = Array.isArray(node.image) ? node.image : [node.image];
      for (const imgNode of imageList) {
        pushImageObj(imgNode, fallbackTitle);
      }
    }

    if (Array.isArray(node['@graph'])) {
      walkJson(node['@graph']);
    }
  };

  let match;
  while ((match = scriptRe.exec(html)) !== null) {
    const attrs = parseHtmlAttributes(match[1]);
    const type = (attrs.type || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/ld+json') continue;

    try {
      const parsed = JSON.parse(match[2].trim());
      walkJson(parsed);
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  return results;
}

/**
 * Extracts `<figure>` caption spans and `<a data-full-src="...">` wrapper spans inside a region.
 *
 * @param {string} regionHtml
 */
function extractRegionMetadataSpans(regionHtml) {
  const figures = extractBalancedBlocks(regionHtml, (tag) => tag === 'figure').map((block) => {
    const capMatch = block.html.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
    return {
      start: block.start,
      end: block.end,
      caption: capMatch ? stripHtmlTags(capMatch[1]) || undefined : undefined,
    };
  });

  const fullSrcLinks = extractBalancedBlocks(
    regionHtml,
    (tag, attrs) => tag === 'a' && Boolean(attrs['data-full-src'])
  ).map((block) => {
    const openMatch = block.html.match(/^<a\b([^>]*)>/i);
    return {
      start: block.start,
      end: block.end,
      attrs: parseHtmlAttributes(openMatch ? openMatch[1] : ''),
      hasImg: false,
    };
  });

  return { figures, fullSrcLinks };
}

/**
 * Extracts image metadata for a static HTML page.
 *
 * Scans content regions (`contentSelector` or `<article>` / `<main>`), JSON-LD
 * `ImageObject` / `image` metadata, and optionally falls back to `og:image`.
 *
 * @param {string} html
 * @param {string} pageUrl
 * @param {{
 *   contentSelector?: string | string[],
 *   includeJsonLd?: boolean,
 *   includeOgFallback?: boolean | 'always',
 *   excludeImagePatterns?: Array<RegExp | string>,
 *   defaultLicense?: string,
 *   defaultGeoLocation?: string,
 *   titleCleanupRegex?: RegExp | string | Array<RegExp | string>,
 * }} [options]
 * @returns {Array<{ url: string, title?: string, caption?: string, license?: string, geoLocation?: string }>}
 */
export function extractImagesFromHtml(html, pageUrl, options = {}) {
  if (!html || typeof html !== 'string') return [];

  const includeJsonLd = options.includeJsonLd !== false;
  const includeOgFallback = options.includeOgFallback !== undefined ? options.includeOgFallback : true;
  const excludeMatchers = compileExcludeMatchers(options.excludeImagePatterns);
  const pageTitle = extractPageTitle(html, options);
  const pageDescription =
    extractMetaContent(html, 'description') || extractMetaContent(html, 'og:description');

  /** @type {Array<{ url: string, title?: string, caption?: string, license?: string, geoLocation?: string }>} */
  const images = [];
  /** @type {Map<string, number>} */
  const indexByUrl = new Map();

  const addImage = (raw) => {
    if (!raw || !raw.url) return;
    const resolvedUrl = resolveImageUrl(raw.url, pageUrl);
    if (!resolvedUrl) return;
    if (excludeMatchers.some((isExcluded) => isExcluded(resolvedUrl))) return;

    const normalized = {
      url: resolvedUrl,
      ...(raw.title ? { title: raw.title.trim() } : {}),
      ...(raw.caption ? { caption: raw.caption.trim() } : {}),
      ...(raw.license || options.defaultLicense
        ? { license: (raw.license || options.defaultLicense).trim() }
        : {}),
      ...(raw.geoLocation || options.defaultGeoLocation
        ? { geoLocation: (raw.geoLocation || options.defaultGeoLocation).trim() }
        : {}),
    };

    if (indexByUrl.has(resolvedUrl)) {
      const existing = images[indexByUrl.get(resolvedUrl)];
      if (!existing.title && normalized.title) existing.title = normalized.title;
      if (!existing.caption && normalized.caption) existing.caption = normalized.caption;
      if (!existing.license && normalized.license) existing.license = normalized.license;
      if (!existing.geoLocation && normalized.geoLocation) existing.geoLocation = normalized.geoLocation;
      return;
    }

    indexByUrl.set(resolvedUrl, images.length);
    images.push(normalized);
  };

  // 1. Scan content regions (<article> / <main> / custom contentSelector)
  const regions = extractContentRegions(html, options.contentSelector);
  for (const region of regions) {
    const { figures, fullSrcLinks } = extractRegionMetadataSpans(region);
    const imgRe = /<img\b([^>]*)>/gi;

    let match;
    while ((match = imgRe.exec(region)) !== null) {
      const pos = match.index;
      const attrs = parseHtmlAttributes(match[1]);
      const parentLink = fullSrcLinks.find((l) => pos >= l.start && pos <= l.end);
      if (parentLink) {
        parentLink.hasImg = true;
      }

      const rawSrc =
        attrs['data-full-src'] ||
        parentLink?.attrs['data-full-src'] ||
        attrs.src ||
        attrs['data-src'];
      if (!rawSrc) continue;

      const parentFigure = figures.find((f) => pos >= f.start && pos <= f.end);
      const alt = attrs.alt?.trim() || parentLink?.attrs['data-photo-alt']?.trim();
      const title =
        parentLink?.attrs['data-photo-title']?.trim() ||
        attrs.title?.trim() ||
        alt ||
        pageTitle;
      const caption =
        parentFigure?.caption ||
        parentLink?.attrs['data-photo-alt']?.trim() ||
        (alt && title && alt !== title ? alt : undefined);
      const geoLocation =
        attrs['data-geo-location']?.trim() ||
        parentLink?.attrs['data-photo-location']?.trim() ||
        undefined;
      const license = attrs['data-license']?.trim() || undefined;

      addImage({ url: rawSrc, title, caption, license, geoLocation });
    }

    // Handle standalone <a data-full-src="..."> elements without a nested <img>
    for (const link of fullSrcLinks) {
      if (link.hasImg) continue;
      const la = link.attrs;
      addImage({
        url: la['data-full-src'],
        title: la['data-photo-title']?.trim() || la['aria-label']?.trim() || pageTitle,
        caption: la['data-photo-alt']?.trim(),
        geoLocation: la['data-photo-location']?.trim(),
      });
    }
  }

  // 2. JSON-LD ImageObject / Article.image extraction
  if (includeJsonLd) {
    for (const jsonImg of extractJsonLdImages(html)) {
      addImage(jsonImg);
    }
  }

  // 3. Open Graph fallback (`includeOgFallback`: true = fallback when empty, 'always' = append)
  if (includeOgFallback === 'always' || (includeOgFallback && images.length === 0)) {
    const ogImage =
      extractMetaContent(html, 'og:image:secure_url') || extractMetaContent(html, 'og:image');
    if (ogImage) {
      const ogAlt = extractMetaContent(html, 'og:image:alt');
      addImage({
        url: ogImage,
        title: pageTitle,
        caption: ogAlt || pageDescription || pageTitle,
      });
    }
  }

  return images;
}

/**
 * Resolves and reads the static HTML file in `distDir` corresponding to `pageUrl`.
 *
 * @param {string} distDir
 * @param {string} pageUrl
 * @returns {{ urlObj: URL, htmlPath: string, html: string | null }}
 */
export function readDistHtmlForUrl(distDir, pageUrl) {
  const resolvedDist = path.resolve(distDir);
  const urlObj = new URL(pageUrl, 'https://example.invalid');

  let decodedPathname = urlObj.pathname;
  try {
    decodedPathname = decodeURIComponent(urlObj.pathname);
  } catch {
    decodedPathname = urlObj.pathname;
  }

  const trimmed = decodedPathname.replace(/^\/+/, '');
  /** @type {string[]} */
  const candidates = [];

  if (!trimmed || decodedPathname.endsWith('/')) {
    candidates.push(path.resolve(resolvedDist, trimmed, 'index.html'));
  } else if (trimmed.endsWith('.html')) {
    candidates.push(path.resolve(resolvedDist, trimmed));
  } else {
    candidates.push(path.resolve(resolvedDist, trimmed, 'index.html'));
    candidates.push(path.resolve(resolvedDist, `${trimmed}.html`));
  }

  for (const candidate of candidates) {
    if (candidate !== resolvedDist && !candidate.startsWith(resolvedDist + path.sep)) {
      continue;
    }
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return {
          urlObj,
          htmlPath: candidate,
          html: fs.readFileSync(candidate, 'utf8'),
        };
      }
    } catch {
      // Continue to next candidate
    }
  }

  return {
    urlObj,
    htmlPath: candidates[0] || resolvedDist,
    html: null,
  };
}

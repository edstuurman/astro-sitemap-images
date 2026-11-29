import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitLastModResolver } from './git.js';
import {
  extractImagesFromHtml,
  extractLastModFromHtml,
  readDistHtmlForUrl,
} from './html.js';
import { enrichSitemapXml } from './xml.js';

const DEFAULT_FRONTMATTER_FIELDS = [
  'updatedDate',
  'updated',
  'lastmod',
  'pubDate',
  'publishedDate',
  'date',
];

/**
 * Normalizes a route pathname to start and end with `/` (`/` remains `/`).
 *
 * @param {string} pathname
 * @returns {string}
 */
function normalizeRoutePath(pathname) {
  let clean = pathname.trim();
  if (!clean.startsWith('/')) clean = `/${clean}`;
  if (!clean.endsWith('/')) clean = `${clean}/`;
  return clean;
}

/**
 * Parses a YAML frontmatter block and returns the first valid date string from `fields`.
 *
 * @param {string} raw
 * @param {string[]} fields
 * @returns {{ iso?: string, slug?: string }}
 */
function parseFrontmatterMetadata(raw, fields) {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return {};
  const fm = fmMatch[1];

  const slugMatch = fm.match(/^slug:\s*['"]?([^'"\r\n]+)['"]?/m);
  const slug = slugMatch ? slugMatch[1].trim().replace(/^\/+|\/+$/g, '') : undefined;

  for (const field of fields) {
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = fm.match(new RegExp(`^${escaped}:\\s*['"]?([^'"\\r\\n#]+)['"]?`, 'm'));
    if (!m) continue;
    const parsed = new Date(m[1].trim());
    if (!Number.isNaN(parsed.getTime())) {
      return { iso: parsed.toISOString(), slug };
    }
  }

  return { slug };
}

/**
 * Recursively collects `.md` / `.mdx` files under a directory.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function collectMarkdownFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectMarkdownFiles(full));
    } else if (/\.(?:md|mdx)$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Builds a `Map<routePathname, isoTimestamp>` from explicit overrides or `src/content/*` frontmatter.
 *
 * @param {string} cwd
 * @param {boolean | Record<string, string | Date> | Map<string, string | Date> | { contentDir?: string, fields?: string[] } | undefined} option
 * @returns {Map<string, string>}
 */
function buildFrontmatterDatesMap(cwd, option) {
  /** @type {Map<string, string>} */
  const datesMap = new Map();
  if (option === false) return datesMap;

  if (option instanceof Map) {
    for (const [route, val] of option.entries()) {
      const d = val instanceof Date ? val : new Date(val);
      if (!Number.isNaN(d.getTime())) {
        datesMap.set(normalizeRoutePath(route), d.toISOString());
      }
    }
    return datesMap;
  }

  const isConfigObj =
    option &&
    typeof option === 'object' &&
    ('contentDir' in option || 'fields' in option);

  if (option && typeof option === 'object' && !isConfigObj) {
    for (const [route, val] of Object.entries(option)) {
      const d = val instanceof Date ? val : new Date(/** @type {string} */ (val));
      if (!Number.isNaN(d.getTime())) {
        datesMap.set(normalizeRoutePath(route), d.toISOString());
      }
    }
    return datesMap;
  }

  const config = isConfigObj ? option : {};
  const contentDir = path.resolve(cwd, config.contentDir || 'src/content');
  const fields =
    Array.isArray(config.fields) && config.fields.length > 0
      ? config.fields
      : DEFAULT_FRONTMATTER_FIELDS;

  if (!fs.existsSync(contentDir)) return datesMap;

  try {
    for (const entry of fs.readdirSync(contentDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name.startsWith('_')) {
        continue;
      }

      const collection = entry.name;
      const collectionDir = path.join(contentDir, collection);
      let maxCollectionMs = 0;

      for (const filePath of collectMarkdownFiles(collectionDir)) {
        try {
          const raw = fs.readFileSync(filePath, 'utf8');
          const { iso, slug: fmSlug } = parseFrontmatterMetadata(raw, fields);
          if (!iso) continue;

          const relNoExt = path
            .relative(collectionDir, filePath)
            .replace(/\.(?:md|mdx)$/i, '')
            .split(path.sep)
            .join('/')
            .replace(/\/index$/i, '');

          const slug = fmSlug || relNoExt;
          const route =
            collection === 'pages'
              ? slug === 'home' || slug === 'index'
                ? '/'
                : normalizeRoutePath(slug)
              : normalizeRoutePath(`/${collection}/${slug}`);

          datesMap.set(route, iso);
          const ms = Date.parse(iso);
          if (!Number.isNaN(ms) && ms > maxCollectionMs) {
            maxCollectionMs = ms;
          }
        } catch {
          // Ignore unreadable markdown entry
        }
      }

      if (maxCollectionMs > 0 && collection !== 'pages') {
        const indexRoute = normalizeRoutePath(`/${collection}`);
        if (!datesMap.has(indexRoute)) {
          datesMap.set(indexRoute, new Date(maxCollectionMs).toISOString());
        }
      }
    }
  } catch {
    // Ignore unreadable content directory
  }

  return datesMap;
}

/**
 * Resolves a git commit timestamp for a URL pathname by probing standard Astro page/content files.
 *
 * @param {string} pathname
 * @param {string} cwd
 * @param {(filePath: string) => string | undefined} gitResolver
 * @returns {string | undefined}
 */
function resolveGitLastModForPath(pathname, cwd, gitResolver) {
  const cleanRoute = pathname.replace(/^\/+|\/+$/g, '');
  /** @type {string[]} */
  const candidates = cleanRoute
    ? [
        path.join('src/pages', `${cleanRoute}.astro`),
        path.join('src/pages', `${cleanRoute}.md`),
        path.join('src/pages', `${cleanRoute}.mdx`),
        path.join('src/pages', cleanRoute, 'index.astro'),
        path.join('src/pages', cleanRoute, 'index.md'),
        path.join('src/pages', cleanRoute, 'index.mdx'),
        path.join('src/content', `${cleanRoute}.md`),
        path.join('src/content', `${cleanRoute}.mdx`),
      ]
    : [
        'src/pages/index.astro',
        'src/pages/index.md',
        'src/pages/index.mdx',
      ];

  for (const relPath of candidates) {
    const absPath = path.resolve(cwd, relPath);
    if (fs.existsSync(absPath)) {
      const iso = gitResolver(relPath);
      if (iso) return iso;
    }
  }

  return undefined;
}

/**
 * Enriches all sitemap XML files inside `distDir` with `<image:image>` and `<lastmod>` tags,
 * and optionally creates a `sitemap.xml` alias to `sitemap-index.xml`.
 *
 * @param {string} distDir
 * @param {import('./index.d.ts').AstroSitemapImagesOptions & { cwd?: string, sitemapFiles?: string[], logger?: { info?: (msg: string) => void, warn?: (msg: string) => void } }} [options]
 * @returns {Promise<{ filesUpdated: number, urlsProcessed: number, imagesAdded: number, lastmodsAdded: number, aliased: boolean }>}
 */
export async function enrichSitemapDirectory(distDir, options = {}) {
  const resolvedDist = path.resolve(distDir);
  const cwd = path.resolve(options.cwd || process.cwd());
  const aliasSitemapXml = options.aliasSitemapXml !== false;
  const includeImages = options.includeImages !== false;
  const includeLastmod = options.includeLastmod !== false;
  const overwriteLastmod = Boolean(options.overwriteLastmod);
  const useGitLastmod = options.gitLastmod !== false;

  const summary = {
    filesUpdated: 0,
    urlsProcessed: 0,
    imagesAdded: 0,
    lastmodsAdded: 0,
    aliased: false,
  };

  if (!fs.existsSync(resolvedDist)) {
    return summary;
  }

  const indexFile = path.join(resolvedDist, 'sitemap-index.xml');
  const hasSitemapIndex = fs.existsSync(indexFile);

  /** @type {string[]} */
  let xmlFiles;
  if (Array.isArray(options.sitemapFiles) && options.sitemapFiles.length > 0) {
    xmlFiles = options.sitemapFiles
      .map((name) => path.resolve(resolvedDist, name))
      .filter((full) => fs.existsSync(full));
  } else {
    xmlFiles = fs
      .readdirSync(resolvedDist, { withFileTypes: true })
      .filter((entry) => {
        if (!entry.isFile()) return false;
        if (!/^sitemap.*\.xml$/i.test(entry.name)) return false;
        if (entry.name.toLowerCase() === 'sitemap-index.xml') return false;
        if (hasSitemapIndex && aliasSitemapXml && entry.name.toLowerCase() === 'sitemap.xml') {
          return false;
        }
        return true;
      })
      .map((entry) => path.join(resolvedDist, entry.name))
      .sort();
  }

  const fmDates = includeLastmod
    ? buildFrontmatterDatesMap(cwd, options.frontmatterDates)
    : new Map();
  const gitResolver = includeLastmod && useGitLastmod ? createGitLastModResolver(cwd) : null;

  /** @type {Map<string, ReturnType<typeof readDistHtmlForUrl>>} */
  const htmlMemo = new Map();
  const getHtml = (pageUrl) => {
    if (!htmlMemo.has(pageUrl)) {
      htmlMemo.set(pageUrl, readDistHtmlForUrl(resolvedDist, pageUrl));
    }
    return htmlMemo.get(pageUrl);
  };

  const htmlOptions = {
    contentSelector: options.contentSelector,
    includeJsonLd: options.includeJsonLd,
    includeOgFallback: options.includeOgFallback,
    excludeImagePatterns: options.excludeImagePatterns,
    defaultLicense: options.defaultLicense,
    defaultGeoLocation: options.defaultGeoLocation,
    titleCleanupRegex: options.titleCleanupRegex,
  };

  for (const xmlPath of xmlFiles) {
    const originalXml = fs.readFileSync(xmlPath, 'utf8');

    const enrichedXml = await enrichSitemapXml(
      originalXml,
      async ({ url, hasLastmod }) => {
        summary.urlsProcessed++;

        const { urlObj, htmlPath, html } = getHtml(url);
        const pathname = urlObj.pathname;
        const normalizedPath = normalizeRoutePath(pathname);

        /** @type {Array<{ url: string, title?: string, caption?: string, license?: string, geoLocation?: string }> | undefined} */
        let images;
        if (includeImages) {
          const extracted = html ? extractImagesFromHtml(html, url, htmlOptions) : [];
          if (typeof options.resolveImages === 'function') {
            const custom = await options.resolveImages({
              url,
              pathname,
              html,
              htmlPath,
              distDir: resolvedDist,
              cwd,
              images: extracted,
            });
            images = Array.isArray(custom) ? custom : extracted;
          } else {
            images = extracted;
          }
          if (images.length > 0) {
            summary.imagesAdded += images.length;
          }
        }

        /** @type {string | Date | null | undefined} */
        let lastmod;
        if (includeLastmod) {
          let defaultLastmod = fmDates.get(normalizedPath);
          if (!defaultLastmod && html) {
            defaultLastmod = extractLastModFromHtml(html);
          }
          if (!defaultLastmod && gitResolver) {
            defaultLastmod = resolveGitLastModForPath(pathname, cwd, gitResolver);
          }

          if (typeof options.resolveLastmod === 'function') {
            const custom = await options.resolveLastmod({
              url,
              pathname,
              html,
              htmlPath,
              distDir: resolvedDist,
              cwd,
              lastmod: defaultLastmod,
            });
            if (custom === undefined) {
              lastmod = defaultLastmod;
            } else if (custom === null || custom === '') {
              lastmod = undefined;
            } else {
              lastmod = custom;
            }
          } else {
            lastmod = defaultLastmod;
          }

          if (lastmod && (!hasLastmod || overwriteLastmod)) {
            summary.lastmodsAdded++;
          }
        }

        return { lastmod, images };
      },
      { overwriteLastmod }
    );

    if (enrichedXml !== originalXml) {
      fs.writeFileSync(xmlPath, enrichedXml, 'utf8');
      summary.filesUpdated++;
    }
  }

  if (aliasSitemapXml && hasSitemapIndex) {
    const aliasFile = path.join(resolvedDist, 'sitemap.xml');
    const indexContent = fs.readFileSync(indexFile);
    const existingAlias = fs.existsSync(aliasFile) ? fs.readFileSync(aliasFile) : null;
    if (!existingAlias || !existingAlias.equals(indexContent)) {
      fs.copyFileSync(indexFile, aliasFile);
    }
    summary.aliased = true;
    options.logger?.info?.('`sitemap.xml` created as alias to `sitemap-index.xml`');
  }

  return summary;
}

/**
 * Astro integration that enriches `@astrojs/sitemap` output during `astro:build:done`
 * with `<image:image>` entries, authentic `<lastmod>` timestamps, and an optional
 * `sitemap.xml` alias to `sitemap-index.xml`.
 *
 * @param {import('./index.d.ts').AstroSitemapImagesOptions} [options]
 * @returns {import('./index.d.ts').AstroIntegration}
 */
export function astroSitemapImages(options = {}) {
  return {
    name: 'astro-sitemap-images',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const distDir = dir instanceof URL ? fileURLToPath(dir) : String(dir);
        const result = await enrichSitemapDirectory(distDir, { ...options, logger });
        logger?.info?.(
          `Enriched ${result.filesUpdated} sitemap file(s) across ${result.urlsProcessed} URL(s) ` +
            `(${result.imagesAdded} image(s), ${result.lastmodsAdded} lastmod(s))`
        );
      },
    },
  };
}

export {
  enrichSitemapXml,
  extractImagesFromHtml,
  extractLastModFromHtml,
  createGitLastModResolver,
};

export default astroSitemapImages;

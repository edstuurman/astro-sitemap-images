export const IMAGE_SITEMAP_NAMESPACE = 'http://www.google.com/schemas/sitemap-image/1.1';

/**
 * Escapes special XML characters in text nodes and attribute values.
 *
 * @param {unknown} str
 * @returns {string}
 */
export function escapeXml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Unescapes basic XML entities when reading `<loc>` / `<image:loc>` values.
 *
 * @param {string} str
 * @returns {string}
 */
function unescapeXml(str) {
  if (!str) return '';
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Formats a single `<image:image>` element in either compact or indented style.
 *
 * @param {{ url?: string, loc?: string, title?: string, caption?: string, license?: string, geoLocation?: string, geo_location?: string }} img
 * @param {string} indent
 * @param {boolean} multiline
 * @returns {string}
 */
function renderImageTag(img, indent, multiline) {
  const loc = img.url || img.loc;
  const geoLocation = img.geoLocation ?? img.geo_location;

  /** @type {string[]} */
  const children = [`<image:loc>${escapeXml(loc)}</image:loc>`];
  if (img.title) {
    children.push(`<image:title>${escapeXml(img.title)}</image:title>`);
  }
  if (img.caption) {
    children.push(`<image:caption>${escapeXml(img.caption)}</image:caption>`);
  }
  if (img.license) {
    children.push(`<image:license>${escapeXml(img.license)}</image:license>`);
  }
  if (geoLocation) {
    children.push(`<image:geo_location>${escapeXml(geoLocation)}</image:geo_location>`);
  }

  if (!multiline) {
    return `<image:image>${children.join('')}</image:image>`;
  }

  const innerIndent = `${indent}  `;
  return `\n${indent}<image:image>\n${children.map((c) => `${innerIndent}${c}`).join('\n')}\n${indent}</image:image>`;
}

/**
 * Normalizes a resolved `lastmod` value into an ISO string (if valid) or trimmed string.
 *
 * @param {string | Date | undefined | null} value
 * @returns {string | undefined}
 */
function normalizeLastmodValue(value) {
  if (!value) return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  return undefined;
}

/**
 * Enriches a sitemap XML document (`<urlset>`) with `<lastmod>` and `<image:image>` elements.
 *
 * - Leaves `<sitemapindex>` documents untouched.
 * - Adds `xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"` on `<urlset>` only when needed.
 * - Preserves existing `<lastmod>` unless `overwriteLastmod: true`.
 * - Deduplicates against existing `<image:loc>` elements so repeated runs are idempotent.
 *
 * @param {string} xml
 * @param {(ctx: { url: string, hasLastmod: boolean, existingLastmod?: string, existingImageCount: number }) =>
 *   ({ lastmod?: string | Date | null, images?: Array<{ url?: string, loc?: string, title?: string, caption?: string, license?: string, geoLocation?: string }>, overwriteLastmod?: boolean } | undefined | null)
 *   | Promise<{ lastmod?: string | Date | null, images?: Array<{ url?: string, loc?: string, title?: string, caption?: string, license?: string, geoLocation?: string }>, overwriteLastmod?: boolean } | undefined | null>
 * } resolveEntry
 * @param {{ overwriteLastmod?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function enrichSitemapXml(xml, resolveEntry, options = {}) {
  if (!xml || typeof xml !== 'string') return xml;
  if (/<sitemapindex\b/i.test(xml)) return xml;
  if (!/<urlset\b/i.test(xml)) return xml;

  const urlBlockRe = /<url\b[^>]*>([\s\S]*?)<\/url>/gi;
  /** @type {Array<{ start: number, end: number, full: string, inner: string }>} */
  const matches = [];
  let match;
  while ((match = urlBlockRe.exec(xml)) !== null) {
    matches.push({
      start: match.index,
      end: urlBlockRe.lastIndex,
      full: match[0],
      inner: match[1],
    });
  }

  let hasAnyImageTag = /<image:image\b/i.test(xml);

  if (matches.length > 0 && typeof resolveEntry === 'function') {
    /** @type {string[]} */
    const chunks = [];
    let cursor = 0;

    for (const block of matches) {
      chunks.push(xml.slice(cursor, block.start));
      cursor = block.end;

      const locMatch = block.inner.match(/<loc\b[^>]*>([\s\S]*?)<\/loc>/i);
      if (!locMatch) {
        chunks.push(block.full);
        continue;
      }

      const url = unescapeXml(locMatch[1].trim());
      const lastmodMatch = block.inner.match(/<lastmod\b[^>]*>([\s\S]*?)<\/lastmod>/i);
      const hasLastmod = Boolean(lastmodMatch);
      const existingLastmod = lastmodMatch ? unescapeXml(lastmodMatch[1].trim()) : undefined;

      /** @type {Set<string>} */
      const existingImageLocs = new Set();
      for (const imgLocMatch of block.inner.matchAll(/<image:loc\b[^>]*>([\s\S]*?)<\/image:loc>/gi)) {
        const existingLoc = unescapeXml(imgLocMatch[1].trim());
        if (existingLoc) existingImageLocs.add(existingLoc);
      }

      const entry = await resolveEntry({
        url,
        hasLastmod,
        existingLastmod,
        existingImageCount: existingImageLocs.size,
      });

      if (!entry) {
        chunks.push(block.full);
        continue;
      }

      let updatedInner = block.inner;
      const multiline = /\r?\n/.test(block.inner);
      const childIndentMatch = block.inner.match(/\r?\n([ \t]*)<loc\b/i);
      const childIndent = childIndentMatch ? childIndentMatch[1] : multiline ? '    ' : '';

      // 1. Inject or replace <lastmod>
      const nextLastmod = normalizeLastmodValue(entry.lastmod);
      const shouldOverwriteLastmod = Boolean(entry.overwriteLastmod ?? options.overwriteLastmod);

      if (nextLastmod) {
        const lastmodTag = `<lastmod>${escapeXml(nextLastmod)}</lastmod>`;
        if (hasLastmod) {
          if (shouldOverwriteLastmod) {
            updatedInner = updatedInner.replace(
              /<lastmod\b[^>]*>[\s\S]*?<\/lastmod>/i,
              lastmodTag
            );
          }
        } else {
          const insertion = multiline ? `\n${childIndent}${lastmodTag}` : lastmodTag;
          updatedInner = updatedInner.replace(
            /(<loc\b[^>]*>[\s\S]*?<\/loc>)/i,
            `$1${insertion}`
          );
        }
      }

      // 2. Inject deduplicated <image:image> elements
      if (Array.isArray(entry.images) && entry.images.length > 0) {
        /** @type {string[]} */
        const newImageTags = [];

        for (const img of entry.images) {
          if (!img) continue;
          const loc = (img.url || img.loc || '').trim();
          if (!loc || existingImageLocs.has(loc)) continue;
          existingImageLocs.add(loc);
          newImageTags.push(renderImageTag({ ...img, url: loc }, childIndent, multiline));
        }

        if (newImageTags.length > 0) {
          hasAnyImageTag = true;
          const payload = newImageTags.join('');
          if (multiline) {
            const trailingMatch = updatedInner.match(/(\r?\n[ \t]*)$/);
            if (trailingMatch) {
              const idx = updatedInner.length - trailingMatch[1].length;
              updatedInner = updatedInner.slice(0, idx) + payload + trailingMatch[1];
            } else {
              updatedInner += payload;
            }
          } else {
            updatedInner += payload;
          }
        }
      }

      const openTagMatch = block.full.match(/^<url\b[^>]*>/i);
      const openTag = openTagMatch ? openTagMatch[0] : '<url>';
      chunks.push(`${openTag}${updatedInner}</url>`);
    }

    chunks.push(xml.slice(cursor));
    xml = chunks.join('');
  }

  // Ensure xmlns:image is declared on <urlset> iff any <image:image> exists
  if (hasAnyImageTag) {
    xml = xml.replace(/<urlset\b([^>]*)>/i, (fullTag, attrs) => {
      if (/\bxmlns:image\s*=/i.test(attrs)) {
        return fullTag;
      }
      return `<urlset${attrs} xmlns:image="${IMAGE_SITEMAP_NAMESPACE}">`;
    });
  }

  return xml;
}

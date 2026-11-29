# astro-sitemap-images

A zero-dependency **Astro** integration that automatically enriches `@astrojs/sitemap` output during `astro:build:done` with Google Image Sitemap (`<image:image>`) tags, authentic per-page `<lastmod>` timestamps, and a `sitemap.xml` alias to `sitemap-index.xml`.

## Features

- **Zero runtime dependencies**: Pure Node.js (`>=18`) built-ins (`node:fs`, `node:path`, `node:url`, `node:child_process`).
- **Automatic image discovery**: Extracts `<img>` elements (with `<figure>` / `<figcaption>` and `data-full-src` support) inside `<article>`, `<main>`, or custom `contentSelector` regions, plus JSON-LD `ImageObject` / `image` metadata and optional `og:image` fallback.
- **Authentic `<lastmod>` resolution**: Combines Markdown/MDX frontmatter dates (`updatedDate`, `pubDate`, `date`), built HTML metadata (`article:modified_time`, `article:published_time`, latest `<time datetime>`), and a single batched `git log` pass with `fs.statSync` fallback.
- **`sitemap.xml` alias**: Copies `sitemap-index.xml` to `sitemap.xml` after enrichment (`aliasSitemapXml: true` by default) for direct browser requests and legacy crawlers.
- **Idempotent XML enrichment**: Safely adds `xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"` only when needed, avoids duplicate `<image:image>` entries, and preserves existing `<lastmod>` values unless `overwriteLastmod: true`.
- **Extensible hooks**: Override or augment extracted metadata per URL via `resolveImages(ctx)` and `resolveLastmod(ctx)`.

## Installation

```bash
npm install -D astro-sitemap-images
```

## Quick Start

Register `astroSitemapImages()` **after** `sitemap()` in `astro.config.mjs` (or `.ts`):

```js
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import astroSitemapImages from 'astro-sitemap-images';

export default defineConfig({
  site: 'https://example.com',
  integrations: [
    sitemap(),
    astroSitemapImages({
      excludeImagePatterns: [/\.svg(?:[?#]|$)/i, /avatar/i],
      titleCleanupRegex: /\s*[-—|:]\s*Example Site$/i,
    }),
  ],
});
```

## Options

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `aliasSitemapXml` | `boolean` | `true` | Copy `sitemap-index.xml` to `sitemap.xml` after enrichment. |
| `includeImages` | `boolean` | `true` | Inject `<image:image>` elements into sitemap `<url>` entries. |
| `includeLastmod` | `boolean` | `true` | Inject `<lastmod>` timestamps into sitemap `<url>` entries. |
| `overwriteLastmod` | `boolean` | `false` | Replace existing `<lastmod>` tags instead of preserving them. |
| `contentSelector` | `string \| string[]` | `undefined` | Simple CSS selector(s) (`tag`, `.class`, `#id`, `[attr]`) to scope HTML image extraction. Defaults to `<article>`, then `<main>`, then `<body>` without header/nav/footer/aside. |
| `includeJsonLd` | `boolean` | `true` | Extract `ImageObject` and `image` properties from `<script type="application/ld+json">`. |
| `includeOgFallback` | `boolean \| 'always'` | `true` | Fall back to `og:image` when no content/JSON-LD images are found (`'always'` appends `og:image` on every page). |
| `excludeImagePatterns` | `Array<RegExp \| string>` | `[/\.svg(?:[?#]|$)/i]` | URL patterns to exclude (`data:`, `blob:`, and `javascript:` URIs are always skipped). |
| `defaultLicense` | `string` | `undefined` | Fallback `<image:license>` URL when not present on an image. |
| `defaultGeoLocation` | `string` | `undefined` | Fallback `<image:geo_location>` string when not present on an image. |
| `titleCleanupRegex` | `RegExp \| string \| Array<RegExp \| string>` | `undefined` | Pattern(s) stripped from `<title>` and `og:title` when deriving image titles. |
| `frontmatterDates` | `boolean \| FrontmatterDatesOptions \| Record<string, string \| Date> \| Map<string, string \| Date>` | `true` | Scan `src/content/*` frontmatter dates (`updatedDate`, `updated`, `lastmod`, `pubDate`, `publishedDate`, `date`), or pass explicit route-to-date mappings. |
| `gitLastmod` | `boolean` | `true` | Fall back to batched `git log` commit timestamps (and `fs.statSync` mtime) for pages without frontmatter or HTML dates. |
| `cwd` | `string` | `process.cwd()` | Project root used for frontmatter scanning and git history lookups. |
| `sitemapFiles` | `string[]` | `undefined` | Explicit list of sitemap filenames in `distDir` to process instead of auto-discovering `sitemap*.xml`. |
| `resolveImages` | `(ctx) => SitemapImage[] \| undefined \| Promise<...>` | `undefined` | Custom hook to filter, augment, or replace `ctx.images` per URL. Return `[]` to suppress images for a route. |
| `resolveLastmod` | `(ctx) => string \| Date \| null \| undefined \| Promise<...>` | `undefined` | Custom hook to override `ctx.lastmod` per URL. Return `null` to omit `<lastmod>`. |

## Custom Hooks Example

```js
astroSitemapImages({
  resolveImages({ pathname, images }) {
    if (pathname.startsWith('/tags/')) return [];
    return images;
  },
  resolveLastmod({ pathname, lastmod }) {
    if (pathname === '/') return new Date().toISOString();
    return lastmod;
  },
});
```

## Standalone Exports

All core helpers are exported for direct programmatic use outside Astro builds:

- `astroSitemapImages(options?)` (default and named export)
- `enrichSitemapDirectory(distDir, options?)`
- `enrichSitemapXml(xml, resolveEntry, options?)`
- `extractImagesFromHtml(html, pageUrl, options?)`
- `extractLastModFromHtml(html)`
- `createGitLastModResolver(cwd?, options?)`

## License

[MIT](./LICENSE) © Edouard Stuurman

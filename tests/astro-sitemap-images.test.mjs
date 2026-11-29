import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import astroSitemapImages, {
  createGitLastModResolver,
  enrichSitemapDirectory,
  enrichSitemapXml,
  extractImagesFromHtml,
  extractLastModFromHtml,
} from '../src/index.js';
import { readDistHtmlForUrl } from '../src/html.js';
import { escapeXml } from '../src/xml.js';

/** @type {string[]} */
const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astro-sitemap-images-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('escapeXml & enrichSitemapXml', () => {
  it('escapes XML special characters', () => {
    assert.equal(
      escapeXml(`Tom & Jerry's "Guide" <1>`),
      'Tom &amp; Jerry&apos;s &quot;Guide&quot; &lt;1&gt;'
    );
  });

  it('enriches minified @astrojs/sitemap XML and stays idempotent across runs', async () => {
    const input =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<url><loc>https://example.com/</loc></url>' +
      '<url><loc>https://example.com/about/</loc></url>' +
      '</urlset>';

    const resolver = ({ url }) => {
      if (url === 'https://example.com/') {
        return {
          lastmod: '2026-05-01T10:00:00.000Z',
          images: [
            {
              url: 'https://example.com/hero.webp',
              title: 'Hero & Banner',
              caption: 'Landing showcase',
              license: 'https://creativecommons.org/licenses/by/4.0/',
              geoLocation: 'Tokyo, Japan',
            },
          ],
        };
      }
      return { lastmod: '2026-04-15T00:00:00.000Z', images: [] };
    };

    const once = await enrichSitemapXml(input, resolver);
    assert.match(once, /xmlns:image="http:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1"/);
    assert.match(once, /<lastmod>2026-05-01T10:00:00\.000Z<\/lastmod>/);
    assert.match(once, /<image:loc>https:\/\/example\.com\/hero\.webp<\/image:loc>/);
    assert.match(once, /<image:title>Hero &amp; Banner<\/image:title>/);
    assert.match(once, /<image:caption>Landing showcase<\/image:caption>/);
    assert.match(
      once,
      /<image:license>https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/<\/image:license>/
    );
    assert.match(once, /<image:geo_location>Tokyo, Japan<\/image:geo_location>/);

    const twice = await enrichSitemapXml(once, resolver);
    assert.equal(twice, once);
  });

  it('preserves existing <lastmod> unless overwriteLastmod is true', async () => {
    const input = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://example.com/post/</loc>
    <lastmod>2025-01-01T00:00:00.000Z</lastmod>
  </url>
</urlset>`;

    const preserved = await enrichSitemapXml(input, () => ({
      lastmod: '2026-02-02T00:00:00.000Z',
    }));
    assert.match(preserved, /<lastmod>2025-01-01T00:00:00\.000Z<\/lastmod>/);
    assert.doesNotMatch(preserved, /xmlns:image/);

    const overwritten = await enrichSitemapXml(
      input,
      () => ({ lastmod: '2026-02-02T00:00:00.000Z' }),
      { overwriteLastmod: true }
    );
    assert.match(overwritten, /<lastmod>2026-02-02T00:00:00\.000Z<\/lastmod>/);
  });

  it('leaves <sitemapindex> documents untouched', async () => {
    const indexXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<sitemap><loc>https://example.com/sitemap-0.xml</loc></sitemap>' +
      '</sitemapindex>';

    const out = await enrichSitemapXml(indexXml, () => ({
      lastmod: '2026-01-01T00:00:00.000Z',
      images: [{ url: 'https://example.com/a.jpg' }],
    }));
    assert.equal(out, indexXml);
  });
});

describe('HTML extraction helpers', () => {
  it('extracts images from <article>, JSON-LD, and <figure> while ignoring chrome & SVGs', () => {
    const html = `<!doctype html>
<html>
  <head>
    <title>Routing Deep Dive — Example Site</title>
    <meta property="og:image" content="/og/fallback.jpg" />
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "BlogPosting",
        "headline": "Routing Deep Dive",
        "image": {
          "@type": "ImageObject",
          "contentUrl": "https://example.com/images/schema-diagram.webp",
          "caption": "Schema architecture diagram",
          "license": "https://example.com/license",
          "contentLocation": { "name": "Amsterdam" }
        }
      }
    </script>
  </head>
  <body>
    <header><img src="/logo.png" alt="Logo" /></header>
    <article>
      <h1>Routing Deep Dive</h1>
      <figure>
        <img src="/images/topology.webp" alt="Network Topology" />
        <figcaption>Multi-region mesh topology</figcaption>
      </figure>
      <img src="/icons/arrow.svg" alt="Arrow" />
      <img src="data:image/png;base64,AAAA" alt="Inline" />
      <img src="/images/avatar-small.jpg" alt="Author" />
    </article>
  </body>
</html>`;

    const images = extractImagesFromHtml(html, 'https://example.com/blog/routing/', {
      excludeImagePatterns: [/\.svg$/i, 'avatar'],
      defaultGeoLocation: 'Netherlands',
      defaultLicense: 'https://example.com/default-license',
    });

    assert.equal(images.length, 2);
    assert.deepEqual(images[0], {
      url: 'https://example.com/images/topology.webp',
      title: 'Network Topology',
      caption: 'Multi-region mesh topology',
      license: 'https://example.com/default-license',
      geoLocation: 'Netherlands',
    });
    assert.deepEqual(images[1], {
      url: 'https://example.com/images/schema-diagram.webp',
      title: 'Routing Deep Dive',
      caption: 'Schema architecture diagram',
      license: 'https://example.com/license',
      geoLocation: 'Amsterdam',
    });
  });

  it('supports custom contentSelector with nested elements and data-full-src', () => {
    const html = `
      <main>
        <div class="sidebar"><img src="/sidebar.jpg" alt="Sidebar" /></div>
        <section class="gallery">
          <div class="grid">
            <a data-full-src="/photos/full-1.webp" data-photo-title="Harbor Dawn" data-photo-alt="Boats at sunrise" data-photo-location="Yokohama">
              <img src="/photos/thumb-1.webp" alt="Thumb" />
            </a>
          </div>
        </section>
      </main>
    `;

    const images = extractImagesFromHtml(html, 'https://example.com/gallery/', {
      contentSelector: '.gallery',
    });

    assert.equal(images.length, 1);
    assert.deepEqual(images[0], {
      url: 'https://example.com/photos/full-1.webp',
      title: 'Harbor Dawn',
      caption: 'Boats at sunrise',
      geoLocation: 'Yokohama',
    });
  });

  it('uses og:image fallback only when needed and cleans page title', () => {
    const html = `
      <html>
        <head>
          <title>About Us | Acme Docs</title>
          <meta name="description" content="Learn about our team." />
          <meta property="og:image" content="/og/about.jpg" />
        </head>
        <body><main><p>No inline images here.</p></main></body>
      </html>
    `;

    const withFallback = extractImagesFromHtml(html, 'https://example.com/about/', {
      titleCleanupRegex: /\s*\|\s*Acme Docs$/i,
    });
    assert.deepEqual(withFallback, [
      {
        url: 'https://example.com/og/about.jpg',
        title: 'About Us',
        caption: 'Learn about our team.',
      },
    ]);

    const disabled = extractImagesFromHtml(html, 'https://example.com/about/', {
      includeOgFallback: false,
    });
    assert.deepEqual(disabled, []);
  });

  it('extracts lastmod with priority: article:modified_time > article:published_time > latest <time>', () => {
    const modHtml = `
      <meta property="article:published_time" content="2025-01-01T00:00:00Z" />
      <meta property="article:modified_time" content="2026-03-10T12:30:00Z" />
      <time datetime="2026-04-01T00:00:00Z"></time>
    `;
    assert.equal(extractLastModFromHtml(modHtml), '2026-03-10T12:30:00.000Z');

    const pubHtml = `
      <meta property="article:published_time" content="2025-06-01T08:00:00Z" />
      <time datetime="2026-04-01T00:00:00Z"></time>
    `;
    assert.equal(extractLastModFromHtml(pubHtml), '2025-06-01T08:00:00.000Z');

    const timeHtml = `
      <time datetime="2025-01-01">Jan 1</time>
      <time datetime="2026-07-15T09:00:00Z">Jul 15</time>
    `;
    assert.equal(extractLastModFromHtml(timeHtml), '2026-07-15T09:00:00.000Z');
  });

  it('reads built HTML safely and blocks directory traversal', () => {
    const distDir = makeTempDir();
    fs.mkdirSync(path.join(distDir, 'about'), { recursive: true });
    fs.writeFileSync(path.join(distDir, 'about/index.html'), '<h1>About</h1>');
    fs.writeFileSync(path.join(distDir, 'contact.html'), '<h1>Contact</h1>');

    assert.equal(readDistHtmlForUrl(distDir, 'https://example.com/about/').html, '<h1>About</h1>');
    assert.equal(
      readDistHtmlForUrl(distDir, 'https://example.com/contact').html,
      '<h1>Contact</h1>'
    );
    assert.equal(readDistHtmlForUrl(distDir, 'https://example.com/../../etc/passwd').html, null);
  });
});

describe('createGitLastModResolver', () => {
  it('falls back to fs.statSync mtime for untracked files and returns undefined when missing', () => {
    const tmpDir = makeTempDir();
    const filePath = path.join(tmpDir, 'sample.astro');
    fs.writeFileSync(filePath, '<div>Hello</div>');

    const resolveGitLastMod = createGitLastModResolver(tmpDir);
    const iso = resolveGitLastMod('sample.astro');
    assert.ok(iso && !Number.isNaN(Date.parse(iso)));
    assert.equal(resolveGitLastMod('missing.astro'), undefined);
  });
});

describe('enrichSitemapDirectory & astroSitemapImages integration', () => {
  it('enriches sitemap files, resolves frontmatter dates, hooks, and creates sitemap.xml alias', async () => {
    const rootDir = makeTempDir();
    const distDir = path.join(rootDir, 'dist');
    const contentDir = path.join(rootDir, 'src/content/blog');
    const pagesDir = path.join(rootDir, 'src/pages');

    fs.mkdirSync(path.join(distDir, 'blog/hello-world'), { recursive: true });
    fs.mkdirSync(path.join(distDir, 'about'), { recursive: true });
    fs.mkdirSync(contentDir, { recursive: true });
    fs.mkdirSync(pagesDir, { recursive: true });

    fs.writeFileSync(
      path.join(contentDir, 'hello-world.md'),
      `---\ntitle: Hello World\npubDate: 2026-01-10\nupdatedDate: 2026-02-20\n---\nBody`
    );
    fs.writeFileSync(path.join(pagesDir, 'about.astro'), '<html><body>About</body></html>');

    fs.writeFileSync(
      path.join(distDir, 'blog/hello-world/index.html'),
      `<article><h1>Hello World</h1><img src="/assets/chart.webp" alt="Chart" /></article>`
    );
    fs.writeFileSync(
      path.join(distDir, 'about/index.html'),
      `<html><head><title>About</title><meta property="og:image" content="/og/about.jpg" /></head><body><main><p>Hi</p></main></body></html>`
    );

    const indexXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<sitemap><loc>https://example.com/sitemap-0.xml</loc></sitemap>' +
      '</sitemapindex>';
    const chunkXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<url><loc>https://example.com/blog/hello-world/</loc></url>' +
      '<url><loc>https://example.com/about/</loc></url>' +
      '</urlset>';

    fs.writeFileSync(path.join(distDir, 'sitemap-index.xml'), indexXml);
    fs.writeFileSync(path.join(distDir, 'sitemap-0.xml'), chunkXml);

    /** @type {string[]} */
    const logs = [];
    const integration = astroSitemapImages({
      cwd: rootDir,
      resolveLastmod: ({ pathname, lastmod }) =>
        pathname === '/about/' ? '2026-06-01T00:00:00.000Z' : lastmod,
      resolveImages: ({ pathname, images }) =>
        pathname === '/about/'
          ? [...images, { url: 'https://example.com/extra.jpg', title: 'Extra' }]
          : images,
    });

    assert.equal(integration.name, 'astro-sitemap-images');
    await integration.hooks['astro:build:done']?.({
      dir: pathToFileURL(distDir),
      logger: { info: (msg) => logs.push(msg) },
    });

    const enrichedChunk = fs.readFileSync(path.join(distDir, 'sitemap-0.xml'), 'utf8');
    assert.match(enrichedChunk, /<lastmod>2026-02-20T00:00:00\.000Z<\/lastmod>/);
    assert.match(enrichedChunk, /<lastmod>2026-06-01T00:00:00\.000Z<\/lastmod>/);
    assert.match(enrichedChunk, /<image:loc>https:\/\/example\.com\/assets\/chart\.webp<\/image:loc>/);
    assert.match(enrichedChunk, /<image:loc>https:\/\/example\.com\/og\/about\.jpg<\/image:loc>/);
    assert.match(enrichedChunk, /<image:loc>https:\/\/example\.com\/extra\.jpg<\/image:loc>/);

    const aliasXml = fs.readFileSync(path.join(distDir, 'sitemap.xml'), 'utf8');
    assert.equal(aliasXml, indexXml);
    assert.ok(logs.length >= 1);

    // Second pass is idempotent
    const secondRun = await enrichSitemapDirectory(distDir, { cwd: rootDir });
    assert.equal(secondRun.filesUpdated, 0);
  });
});

export interface SitemapImage {
  url: string;
  loc?: string;
  title?: string;
  caption?: string;
  license?: string;
  geoLocation?: string;
}

export interface ExtractImagesOptions {
  contentSelector?: string | string[];
  includeJsonLd?: boolean;
  includeOgFallback?: boolean | 'always';
  excludeImagePatterns?: Array<RegExp | string>;
  defaultLicense?: string;
  defaultGeoLocation?: string;
  titleCleanupRegex?: RegExp | string | Array<RegExp | string>;
}

export interface FrontmatterDatesOptions {
  contentDir?: string;
  fields?: string[];
}

export interface ResolveImagesContext {
  url: string;
  pathname: string;
  html: string | null;
  htmlPath: string;
  distDir: string;
  cwd: string;
  images: SitemapImage[];
}

export interface ResolveLastmodContext {
  url: string;
  pathname: string;
  html: string | null;
  htmlPath: string;
  distDir: string;
  cwd: string;
  lastmod?: string;
}

export interface AstroSitemapImagesOptions extends ExtractImagesOptions {
  aliasSitemapXml?: boolean;
  includeImages?: boolean;
  includeLastmod?: boolean;
  overwriteLastmod?: boolean;
  frontmatterDates?:
    | boolean
    | FrontmatterDatesOptions
    | Record<string, string | Date>
    | Map<string, string | Date>;
  gitLastmod?: boolean;
  cwd?: string;
  sitemapFiles?: string[];
  resolveImages?: (
    ctx: ResolveImagesContext
  ) => SitemapImage[] | undefined | Promise<SitemapImage[] | undefined>;
  resolveLastmod?: (
    ctx: ResolveLastmodContext
  ) => string | Date | null | undefined | Promise<string | Date | null | undefined>;
}

export interface EnrichSitemapEntryContext {
  url: string;
  hasLastmod: boolean;
  existingLastmod?: string;
  existingImageCount: number;
}

export interface EnrichSitemapEntryResult {
  lastmod?: string | Date | null;
  images?: SitemapImage[];
  overwriteLastmod?: boolean;
}

export interface EnrichSitemapXmlOptions {
  overwriteLastmod?: boolean;
}

export interface EnrichSitemapDirectorySummary {
  filesUpdated: number;
  urlsProcessed: number;
  imagesAdded: number;
  lastmodsAdded: number;
  aliased: boolean;
}

export interface AstroLogger {
  info?: (message: string) => void;
  warn?: (message: string) => void;
}

export interface AstroIntegration {
  name: string;
  hooks: {
    'astro:build:done'?: (options: {
      dir: URL | string;
      logger?: AstroLogger;
    }) => void | Promise<void>;
    [key: string]: ((...args: any[]) => any) | undefined;
  };
}

export function astroSitemapImages(options?: AstroSitemapImagesOptions): AstroIntegration;
export default astroSitemapImages;

export function enrichSitemapDirectory(
  distDir: string,
  options?: AstroSitemapImagesOptions & { logger?: AstroLogger }
): Promise<EnrichSitemapDirectorySummary>;

export function enrichSitemapXml(
  xml: string,
  resolveEntry: (
    ctx: EnrichSitemapEntryContext
  ) => EnrichSitemapEntryResult | null | undefined | Promise<EnrichSitemapEntryResult | null | undefined>,
  options?: EnrichSitemapXmlOptions
): Promise<string>;

export function extractImagesFromHtml(
  html: string,
  pageUrl: string,
  options?: ExtractImagesOptions
): SitemapImage[];

export function extractLastModFromHtml(html: string): string | undefined;

export function createGitLastModResolver(
  cwd?: string,
  options?: { statFallback?: boolean }
): (filePath: string) => string | undefined;

// Site settings: `site.yaml` at the root of the site code, captured into the code release, checked when the
// release is prepared, never served. The same keys, limits and rules as the engine's parser.
//
//   version: 1
//   authoring: blocks-v3
//   pageImage: first             # a page that names no image has the first picture of its body
//   delivery:
//     assetPrefix: /news/_fw     # code and media URLs of live pages under this path
//     csp: strict                # live pages send a Content-Security-Policy (default: off)
//   links:
//     external: [/about, /products/**]   # pages another system serves on the same host
//   blocks:                       # the module an embedding app loads (X-Foliwake-Blocks), for a site whose
//     entry: scripts/blocks.js    # components/components.json the engine generates
//     contract: 2
//     eventPrefix: demo
//   head:
//     fields: [topic_title, number]   # page fields each page names in <head> (`foliwake:field:<name>` meta)
//     icon: styles/icons/favicon.svg  # icons, theme colour and link preview defaults (site-head.ts)
//   chrome:                       # the pages whose bodies are every page's <header> and <footer>
//     header: /nav
//     footer: /footer
//   redirects:                    # the tables of old and new addresses (redirect-settings.ts)
//     from: [{ path: moves.csv }]
//   sitemap: true                 # the pages anybody may read, at /sitemap.xml (sitemap-setting.ts)
//   languages:                    # the folders that hold the same pages in other languages
//     folders: { /: en, /de: de } # (the engine's own reader, engine-formats/language-settings.ts)
//
// `authoring` is the default dialect of the site's pages; front matter overrides it per page.
// No file, or no key, means the default of that key. Pure: no store, no clock, no environment.
import { type LanguageSettings, readLanguages } from '../engine-formats/language-settings.js';
import { BLOCKS_ENTRY_RULE, type BlocksEntry, parseBlocksEntry } from './blocks-entry.js';
import { AUTHORING_DIALECTS, PAGE_FIELD_NAME_MAX_LENGTH, PAGE_FIELD_NAME_PATTERN } from './constants.js';
import { assetPrefixProblem } from './delivery-paths.js';
import { DEFAULT_SITEMAP_TARGET, globProblem } from './query.js';
import { type RedirectSource, readRedirects } from './redirect-settings.js';
import { CHROME_SLOTS, type SiteChrome, chromePathProblem } from './site-chrome.js';
import { HEAD_SETTING_KEYS, type SiteHead, readHeadSettings } from './site-head.js';
import { type SitemapSetting, sitemapSettingTargetProblem } from './sitemap-setting.js';
import {
  type FileProblem,
  type ParsedYaml,
  decodeUtf8,
  describeNode,
  fileProblem,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseYaml,
  problemRecorder,
  yamlProblems,
} from './yaml.js';

export type { RedirectSource } from './redirect-settings.js';
export type { SiteChrome } from './site-chrome.js';
export type { SiteHead, ThemeColors } from './site-head.js';
export type { SitemapSetting } from './sitemap-setting.js';
export type { LanguageFolder, LanguageSettings } from '../engine-formats/language-settings.js';

/** The release-root file name. */
export const SITE_FILE = 'site.yaml';

export const SITE_CONFIG_LIMITS = Object.freeze({ fileBytes: 64 * 1024, externalLinks: 200, headFields: 32 });

/** The policies `delivery.csp` may name. */
export const CSP_MODES = ['off', 'strict'] as const;
export type CspMode = (typeof CSP_MODES)[number];

/** The ways `pageImage` may name: `first` takes the first picture of the page. */
export const PAGE_IMAGE_SETTINGS = ['first'] as const;
export type PageImageSetting = (typeof PAGE_IMAGE_SETTINGS)[number];

/** How live pages are delivered. */
export interface DeliverySettings {
  /** The path code and media URLs of live pages are under (`/news/_fw`); null: the host root. */
  assetPrefix: string | null;
  /** `strict`: live pages send a Content-Security-Policy. */
  csp: CspMode;
}

export interface SiteConfig {
  /** The default dialect; null when the file has no `authoring` key. */
  authoring: string | null;
  /** How a page that names no image gets its page image; null: it has none. */
  pageImage: PageImageSetting | null;
  delivery: DeliverySettings;
  /** Path globs of pages another system serves on this host: links to them are not reported. */
  externalLinks: string[];
  /** The blocks module of a generated descriptor; null when the file names none. */
  blocks: BlocksEntry | null;
  /** The page fields a page names in its <head> (`head.fields`), in this order; empty: none. */
  headFields: string[];
  /** The icons, theme colour and link preview defaults of `head` (site-head.ts); null: none. */
  head: SiteHead | null;
  /** The fragment pages of the site's header and footer (`chrome`); null: pages have none. */
  chrome: SiteChrome | null;
  /** The tables of old and new addresses (`redirects.from`), in this order; no key: the file has no `redirects`. */
  redirects?: RedirectSource[];
  /** The site asks for a sitemap (`sitemap`), served at `target`; no key: it does not. */
  sitemap?: SitemapSetting;
  /** The folders or endings of the site's languages (`languages`); no key: its pages have no counterparts. */
  languages?: LanguageSettings;
}

/** The settings of a site without `site.yaml`, or of a file with only `version: 1`. */
export const DEFAULT_SITE_CONFIG: SiteConfig = Object.freeze({
  authoring: null,
  pageImage: null,
  delivery: Object.freeze({ assetPrefix: null, csp: 'off' as const }),
  externalLinks: [],
  blocks: null,
  headFields: [],
  head: null,
  chrome: null,
});

export type SiteConfigResult =
  { config: SiteConfig; problems?: undefined } | { config?: undefined; problems: FileProblem[] };

type Recorder = ReturnType<typeof problemRecorder>;
type Pair = { key: unknown; value: unknown };

const ROOT_KEYS = [
  'version',
  'authoring',
  'pageImage',
  'delivery',
  'links',
  'blocks',
  'head',
  'chrome',
  'redirects',
  'sitemap',
  'languages',
];
const SITEMAP_KEYS = ['target'];
const DELIVERY_KEYS = ['assetPrefix', 'csp'];
const LINKS_KEYS = ['external'];
const HEAD_KEYS = ['fields', ...HEAD_SETTING_KEYS];
// Front matter keys with a place of their own: never page fields, so never in `head.fields`.
const NOT_PAGE_FIELDS = ['id', 'path', 'title', 'description', 'lang', 'template', 'authoring'];

const scalarOf = (node: unknown): unknown => (isScalar(node) ? node.value : undefined);

// The known pairs of a mapping by key; an unknown key is reported at `field` (null: the root).
function pairsOf(
  map: { items: unknown[] },
  known: readonly string[],
  field: string | null,
  at: Recorder,
): Map<string, Pair> {
  const pairs = new Map<string, Pair>();
  for (const pair of map.items) {
    if (!isPair(pair)) continue;
    const key = scalarOf(pair.key);
    if (typeof key === 'string' && known.includes(key)) pairs.set(key, pair);
    else at(pair.key, field, `unknown key ${JSON.stringify(key ?? null)}; allowed: ${known.join(', ')}`);
  }
  return pairs;
}

// The mapping of a section key, or null after reporting what was found instead.
function sectionOf(pair: Pair, field: string, expected: string, at: Recorder): { items: unknown[] } | null {
  if (isMap(pair.value)) return pair.value;
  at(pair.value ?? pair.key, field, `must be ${expected}, found ${describeNode(pair.value)}`);
  return null;
}

function readAuthoring(pair: Pair | undefined, at: Recorder): string | null {
  if (!pair) return null;
  const value = scalarOf(pair.value);
  if (typeof value === 'string' && AUTHORING_DIALECTS.includes(value)) return value;
  const allowed = AUTHORING_DIALECTS.join(', ');
  at(pair.value ?? pair.key, 'authoring', `unknown dialect ${JSON.stringify(value ?? null)}; allowed: ${allowed}`);
  return null;
}

function readPageImage(pair: Pair | undefined, at: Recorder): PageImageSetting | null {
  if (!pair) return null;
  const value = scalarOf(pair.value);
  const setting = PAGE_IMAGE_SETTINGS.find((known) => known === value);
  if (setting !== undefined) return setting;
  const allowed = PAGE_IMAGE_SETTINGS.join(', ');
  at(pair.value ?? pair.key, 'pageImage', `unknown value ${JSON.stringify(value ?? null)}; allowed: ${allowed}`);
  return null;
}

function readAssetPrefix(pair: Pair | undefined, at: Recorder): string | null {
  if (!pair) return null;
  const value = scalarOf(pair.value);
  const problem = assetPrefixProblem(value);
  if (problem === null) return value as string;
  at(pair.value ?? pair.key, 'delivery.assetPrefix', problem);
  return null;
}

function readCsp(pair: Pair | undefined, at: Recorder): CspMode {
  if (!pair) return 'off';
  const value = scalarOf(pair.value);
  const mode = CSP_MODES.find((known) => known === value);
  if (mode !== undefined) return mode;
  const allowed = CSP_MODES.join(', ');
  at(pair.value ?? pair.key, 'delivery.csp', `unknown policy ${JSON.stringify(value ?? null)}; allowed: ${allowed}`);
  return 'off';
}

function readDelivery(pair: Pair | undefined, at: Recorder): DeliverySettings {
  if (!pair) return DEFAULT_SITE_CONFIG.delivery;
  const section = sectionOf(pair, 'delivery', 'a mapping', at);
  if (section === null) return DEFAULT_SITE_CONFIG.delivery;
  const fields = pairsOf(section, DELIVERY_KEYS, 'delivery', at);
  return { assetPrefix: readAssetPrefix(fields.get('assetPrefix'), at), csp: readCsp(fields.get('csp'), at) };
}

/** Why one item of `links.external` is not a glob (null: it is). */
function externalGlobProblem(item: unknown): string | null {
  const value = scalarOf(item);
  return typeof value === 'string' ? globProblem(value) : `must be a string, found ${describeNode(item)}`;
}

function readGlobList(node: unknown, at: Recorder): string[] {
  const field = 'links.external';
  if (!isSeq(node)) {
    at(node, field, `must be a list of path globs, found ${describeNode(node)}`);
    return [];
  }
  if (node.items.length > SITE_CONFIG_LIMITS.externalLinks) {
    at(node, field, `lists ${node.items.length} globs; at most ${SITE_CONFIG_LIMITS.externalLinks}`);
    return [];
  }
  const globs: string[] = [];
  for (const item of node.items) {
    const problem = externalGlobProblem(item);
    if (problem === null) globs.push(scalarOf(item) as string);
    else at(item, field, `glob ${JSON.stringify(scalarOf(item) ?? null)} ${problem}`);
  }
  return globs;
}

function readLinks(pair: Pair | undefined, at: Recorder): string[] {
  if (!pair) return [];
  const section = sectionOf(pair, 'links', 'a mapping', at);
  if (section === null) return [];
  const external = pairsOf(section, LINKS_KEYS, 'links', at).get('external');
  return external ? readGlobList(external.value, at) : [];
}

// The fields of `blocks` by key, every key and value as the engine reads them: a value that is not a plain
// scalar, or a key that is not one, never matches the rule of blocks-entry.ts.
function blocksFields(map: { items: unknown[] }): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const item of map.items) {
    if (isPair(item)) fields[String(scalarOf(item.key))] = scalarOf(item.value);
  }
  return fields;
}

function readBlocks(pair: Pair | undefined, at: Recorder): BlocksEntry | null {
  if (!pair) return null;
  const section = sectionOf(pair, 'blocks', 'a mapping', at);
  if (section === null) return null;
  const blocks = parseBlocksEntry(blocksFields(section));
  if (blocks === null) at(section, 'blocks', BLOCKS_ENTRY_RULE);
  return blocks;
}

/** Why `name` cannot be in `head.fields` (null: it can). */
function headFieldProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'must be a page field name';
  if (NOT_PAGE_FIELDS.includes(name)) return 'is a front matter key with a meaning of its own, not a page field';
  const shaped = name.length <= PAGE_FIELD_NAME_MAX_LENGTH && PAGE_FIELD_NAME_PATTERN.test(name);
  if (!shaped) {
    const length = `at most ${PAGE_FIELD_NAME_MAX_LENGTH} characters`;
    return `is not a page field name (a lower-case letter, then lower-case letters, digits and _, ${length})`;
  }
  return null;
}

function readFieldList(node: unknown, at: Recorder): string[] {
  const field = 'head.fields';
  if (!isSeq(node)) {
    at(node, field, `must be a list of page field names, found ${describeNode(node)}`);
    return [];
  }
  if (node.items.length > SITE_CONFIG_LIMITS.headFields) {
    at(node, field, `lists ${node.items.length} names; at most ${SITE_CONFIG_LIMITS.headFields}`);
    return [];
  }
  const names: string[] = [];
  for (const item of node.items) {
    const value = scalarOf(item);
    const problem = names.includes(value as string) ? 'is listed twice' : headFieldProblem(value);
    if (problem === null) names.push(value as string);
    else at(item, field, `${JSON.stringify(value ?? null)} ${problem}`);
  }
  return names;
}

type HeadConfig = Pick<SiteConfig, 'headFields' | 'head'>;

function readHead(pair: Pair | undefined, at: Recorder): HeadConfig {
  if (!pair) return { headFields: [], head: null };
  const section = sectionOf(pair, 'head', 'a mapping', at);
  if (section === null) return { headFields: [], head: null };
  const pairs = pairsOf(section, HEAD_KEYS, 'head', at);
  const fields = pairs.get('fields');
  return { headFields: fields ? readFieldList(fields.value, at) : [], head: readHeadSettings(pairs, at) };
}

function readChromePath(pair: Pair, slot: string, at: Recorder): string | null {
  const value = scalarOf(pair.value);
  const problem = chromePathProblem(value);
  if (problem === null) return value as string;
  at(pair.value ?? pair.key, `chrome.${slot}`, `${JSON.stringify(value ?? null)} ${problem}`);
  return null;
}

function readChrome(pair: Pair | undefined, at: Recorder): SiteChrome | null {
  if (!pair) return null;
  const section = sectionOf(pair, 'chrome', 'a mapping of header and footer pages', at);
  if (section === null) return null;
  const slots = pairsOf(section, CHROME_SLOTS, 'chrome', at);
  if (slots.size === 0) at(section, 'chrome', 'names no page; give `header`, `footer` or both');
  const chrome: SiteChrome = {};
  for (const [slot, slotPair] of slots) {
    const path = readChromePath(slotPair, slot, at);
    if (path !== null) chrome[slot as keyof SiteChrome] = path;
  }
  return chrome;
}

function readRedirectTables(pair: Pair | undefined, at: Recorder): Pick<SiteConfig, 'redirects'> {
  return pair ? { redirects: readRedirects(pair.value, at) } : {};
}

function readSitemapTarget(pair: Pair, at: Recorder): string {
  const value = scalarOf(pair.value);
  const problem = typeof value === 'string' ? sitemapSettingTargetProblem(value) : 'must be a path ending in .xml';
  if (problem === null) return value as string;
  at(pair.value ?? pair.key, 'sitemap.target', `${JSON.stringify(value ?? null)} ${problem}`);
  return DEFAULT_SITEMAP_TARGET;
}

// `sitemap: true`, or a mapping with `target`; anything else is reported.
function sitemapOf(pair: Pair, at: Recorder): SitemapSetting {
  const setting = { target: DEFAULT_SITEMAP_TARGET };
  if (scalarOf(pair.value) === true) return setting;
  if (!isMap(pair.value)) {
    const found = describeNode(pair.value);
    at(pair.value ?? pair.key, 'sitemap', `must be \`true\` or a mapping with \`target\`, found ${found}`);
    return setting;
  }
  const target = pairsOf(pair.value, SITEMAP_KEYS, 'sitemap', at).get('target');
  if (target) return { target: readSitemapTarget(target, at) };
  if (pair.value.items.length === 0) at(pair.value, 'sitemap', 'names no `target`; write `sitemap: true`');
  return setting;
}

function readSitemap(pair: Pair | undefined, at: Recorder): Pick<SiteConfig, 'sitemap'> {
  return pair ? { sitemap: sitemapOf(pair, at) } : {};
}

// A message of the engine's reader names its field first (`languages.folders: …`, `languages.default "x" …`).
const LANGUAGES_FIELD = /^(languages(?:\.[a-z]+)?):? /;

/** The engine's reader of `languages`, its problems recorded with the field apart, as this package records them. */
function readLanguageSettings(pair: Pair | undefined, at: Recorder): Pick<SiteConfig, 'languages'> {
  if (!pair) return {};
  const report = (node: unknown, message: string): void => {
    const field = LANGUAGES_FIELD.exec(message);
    at(node, field?.[1] ?? 'languages', field ? message.slice(field[0].length) : message);
  };
  return { languages: readLanguages(pair.value, report) };
}

// The settings of a root mapping; every problem goes to `at`.
function readSettings(root: { items: unknown[] }, at: Recorder): SiteConfig {
  const fields = pairsOf(root, ROOT_KEYS, null, at);
  if (scalarOf(fields.get('version')?.value) !== 1) at(root, 'version', '`version: 1` is required');
  return {
    authoring: readAuthoring(fields.get('authoring'), at),
    pageImage: readPageImage(fields.get('pageImage'), at),
    delivery: readDelivery(fields.get('delivery'), at),
    externalLinks: readLinks(fields.get('links'), at),
    blocks: readBlocks(fields.get('blocks'), at),
    ...readHead(fields.get('head'), at),
    chrome: readChrome(fields.get('chrome'), at),
    ...readRedirectTables(fields.get('redirects'), at),
    ...readSitemap(fields.get('sitemap'), at),
    ...readLanguageSettings(fields.get('languages'), at),
  };
}

/** Parses and checks the bytes of `site.yaml`. Every problem is reported; a config only when there is none. */
export function parseSiteConfig(bytes: Uint8Array): SiteConfigResult {
  if (bytes.byteLength > SITE_CONFIG_LIMITS.fileBytes) {
    return {
      problems: [fileProblem(`the file has ${bytes.byteLength} bytes; at most ${SITE_CONFIG_LIMITS.fileBytes}`)],
    };
  }
  const text = decodeUtf8(bytes);
  if (text === null) return { problems: [fileProblem('the file is not valid UTF-8')] };
  const parsed: ParsedYaml = parseYaml(text, { line: 1, column: 1 });
  if (parsed.issues.length > 0) return { problems: yamlProblems(parsed) };

  const problems: FileProblem[] = [];
  const at = problemRecorder(parsed, problems);
  const root = parsed.contents;
  if (!isMap(root)) {
    at(root, null, `the file must be a mapping with \`version: 1\`, found ${describeNode(root)}`);
    return { problems };
  }
  const config = readSettings(root, at);
  return problems.length > 0 ? { problems } : { config };
}

// The project's own settings on a new site (`site create`, `connect --create`). A server makes a new site with one
// source for the pages of content/ and its defaults; `foliwake.config.json` may say more: address rules, the owned
// paths, how images and data files are handled, whether collection tables are read. This reads the file before
// anything is sent, sorts each setting into taken, the server's own, or impossible, and puts the taken ones on the
// site once it exists (`sites.update`).
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import type { CoreCaller } from './core-types.js';
import { ConnectRefused } from './connect-choices.js';
import { knownSetting, objectsOf, unknownInRules } from './project-entry.js';
import { type CollectionInput, collectionInputs } from './files/collection-tables.js';
import { type Json, PROJECT_FILE, isObject, readCollectionTexts, readProjectFile } from './project-file.js';
import { COMMAND } from './settings.js';

const C = COMMAND;
const CONTENT = 'content';
const LOCAL_MARKDOWN = 'local-markdown';
/** The plugin of the source a server makes for the pages of content/. */
const PUSHED = 'cli-push';
/** The id of that source (the engine's SITE_SOURCE_ID, src/sites/provisioning.ts). */
const NEW_SOURCE = 'content';

/** Settings of the site that say how its pages are made: taken as they are. */
const SITE_TAKEN = ['media', 'codeRelease', 'files', 'data', 'collections'];
/** Settings that mean nothing any more: never sent, whatever they hold, and said. */
const SITE_RETIRED = ['sitemap'];
/** This computer's own settings, or ones the new site gets with its id: nothing to say. */
const SITE_LOCAL = ['id', 'org', 'code', 'sources', 'stateDir', 'storage', 'previewTokenEnv', 'draftPicturesDir'];
/** Addresses and caches: the server has its own. */
const SITE_OF_SERVER = [
  'liveHosts',
  'liveAliases',
  'previewBaseHost',
  'liveUrl',
  'previewUrl',
  'branchHostDomain',
  'cache',
];
const SITE_KEYS = [SITE_TAKEN, SITE_RETIRED, SITE_LOCAL, SITE_OF_SERVER];
const CODE_LOCAL = ['root', 'repository'];
const CODE_OF_SERVER = ['defaultBranch', 'deployBranch', 'buildPrefix'];
/** The file's own keys besides the sites: this computer's, and what an installation says for all its sites. */
const FILE_LOCAL = ['version', 'sites', 'listeners'];
const FILE_OF_SERVER = ['cache', 'addresses', 'provisioning', 'files'];
const SOURCE_TAKEN = ['owns', 'mappings', 'displayName'];
const SOURCE_LOCAL = ['id', 'plugin', 'settings', 'enabled'];
/** Settings of a source that the pages of a project folder have no use for. */
const SOURCE_WITHOUT_USE = ['operator', 'credentials'];
/** `root` is compared with content/; `within` guards this computer's folder. */
const LOCAL_SOURCE_SETTINGS = ['root', 'within'];

export interface ProjectSettings {
  /** The file they are from, for messages. */
  from: string;
  /** Settings of the source of content/, by key. */
  source: Json;
  /** Settings of the site, by key. */
  site: Json;
  /** Settings the server has its own values for. */
  ofServer: string[];
  /** Settings of the entry that no server uses any more. */
  retired: string[];
  /** What a new site cannot take, each as one line. */
  impossible: string[];
  /** Collections of the code that read a source the new site will not have under that id, each as one line. */
  unreadSources: string[];
  /** The folder's file differs from the committed one that was read. */
  changed: boolean;
}

const pick = (from: Json, keys: readonly string[]): Json =>
  Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));

const others = (from: Json, ...known: ReadonlyArray<readonly string[]>): string[] =>
  Object.keys(from).filter((key) => !known.some((keys) => keys.includes(key)));

/** The entry of the new site: the one with its id, or the only one. */
function entryFor(file: Json, from: string, site: string): Json {
  const entries = objectsOf(file, 'sites', from, others(file, FILE_LOCAL, FILE_OF_SERVER));
  const named = entries.find((entry) => entry.id === site);
  if (named || entries.length === 1) return named ?? entries[0];
  const ids = entries.map((entry) => String(entry.id)).join(', ');
  throw new ConnectRefused(
    `${from} lists several sites (${ids}) and none is ${site}, so it is not clear whose settings the new site takes. ` +
      `Use one of those ids, or add an entry for ${site}. Nothing was created.`,
  );
}

const readsContent = (cwd: string, source: Json): boolean =>
  source.plugin === LOCAL_MARKDOWN &&
  isObject(source.settings) &&
  typeof source.settings.root === 'string' &&
  path.resolve(cwd, source.settings.root) === path.join(path.resolve(cwd), CONTENT);

const sourceName = (source: Json): string => `source ${String(source.id)} (${String(source.plugin)})`;

function impossibleSource(source: Json): string {
  if (source.plugin === LOCAL_MARKDOWN)
    return `${sourceName(source)}: only ${CONTENT}/ is sent from a project folder`;
  return `${sourceName(source)}: an admin adds it to the site afterwards with \`${C} source add\``;
}

const unknownLine = (key: string): string => `unknown setting "${key}"`;

/** Settings of the source of content/ that the server's source has no place for. */
function impossibleOfContent(source: Json): string[] {
  const unused = SOURCE_WITHOUT_USE.filter((key) => source[key] !== undefined);
  const inRules = unknownInRules(source.mappings);
  const unknown = [
    ...others(source, SOURCE_TAKEN, SOURCE_LOCAL, SOURCE_WITHOUT_USE),
    ...others(source.settings as Json, LOCAL_SOURCE_SETTINGS).map((key) => `settings.${key}`),
    ...inRules,
  ];
  const lost = inRules.length > 0 ? ['mappings: an address rule has an unknown setting, so none is taken'] : [];
  return [...unused, ...unknown.map(unknownLine), ...lost].map((what) => `${sourceName(source)}: ${what}`);
}

/**
 * Sources a new site does not have. A disabled one is nothing to miss, and lends nothing, except when it is the only
 * one that reads content/: the new site would read pages that the project leaves out.
 */
function impossibleSources(sources: readonly Json[], content: Json | undefined, reads: (source: Json) => boolean) {
  const enabled = sources.filter((source) => source !== content && source.enabled !== false);
  const off = content ? undefined : sources.find((source) => source.enabled === false && reads(source));
  const line = off && `${sourceName(off)}: it is disabled here, and a new site reads ${CONTENT}/`;
  return [...enabled.map(impossibleSource), ...(line ? [line] : [])];
}

const isLocalHost = (value: unknown): boolean => {
  const hosts = Array.isArray(value) ? value : [value];
  return hosts.every((host) => typeof host === 'string' && /(^|\.)localhost$/.test(host));
};

function settingsOfServer(file: Json, entry: Json): string[] {
  const named = SITE_OF_SERVER.filter((key) => entry[key] !== undefined && !isLocalHost(entry[key]));
  const code = isObject(entry.code) ? Object.keys(pick(entry.code, CODE_OF_SERVER)) : [];
  const top = Object.keys(pick(file, FILE_OF_SERVER)).map((key) => `the file's own ${key}`);
  return [...named, ...code.map((key) => `code.${key}`), ...top];
}

/** Keys no version of the file has here (a typing error, or a newer file), and the known settings lost with them. */
function unknownSettings(file: Json, entry: Json): string[] {
  const code = isObject(entry.code) ? others(entry.code, CODE_LOCAL, CODE_OF_SERVER) : [];
  const settings = SITE_TAKEN.map((key) => knownSetting(key, entry[key]));
  const unknown = [
    ...others(file, FILE_LOCAL, FILE_OF_SERVER),
    ...others(entry, ...SITE_KEYS),
    ...code.map((key) => `code.${key}`),
    ...settings.flatMap((setting) => setting.unknown),
  ];
  return [...unknown.map(unknownLine), ...settings.flatMap((setting) => setting.lost ?? [])];
}

/** The site settings to take, without the keys the engine does not know. */
function takenOfSite(entry: Json): Json {
  const known = SITE_TAKEN.map((key) => [key, knownSetting(key, entry[key]).value] as const);
  return Object.fromEntries(known.filter(([, value]) => value !== undefined));
}

/**
 * The source settings to take. The whole site (`owns: ["/"]`) is what a new site's source has anyway; address rules
 * with an unknown key are left out together.
 */
function takenOfContent(source: Json): Json {
  const keys = SOURCE_TAKEN.filter((key) => key !== 'mappings' || unknownInRules(source.mappings).length === 0);
  const { owns, ...rest } = pick(source, keys);
  return owns === undefined || isDeepStrictEqual(owns, ['/']) ? rest : { owns, ...rest };
}

/**
 * The settings of the project in `cwd` for the new site `site`: of the file in `commit` when that commit is sent, else
 * of the file in the folder. None without a project file.
 */
export async function readProjectSettings(
  cwd: string,
  site: string,
  commit: string | null,
): Promise<ProjectSettings> {
  const { file, from, notCommitted, changed } = await readProjectFile(cwd, commit);
  const inputs = collectionInputs(await readCollectionTexts(cwd, commit));
  const empty = { from, source: {}, site: {}, ofServer: [], retired: [], changed };
  if (notCommitted) {
    const impossible = [`the whole file: it is not in commit ${commit?.slice(0, 7)}; commit it first`];
    return { ...empty, impossible, unreadSources: unreadSources(inputs, undefined, []) };
  }
  if (!file) return { ...empty, impossible: [], unreadSources: unreadSources(inputs, undefined, []) };
  const entry = entryFor(file, from, site);
  const reads = (source: Json): boolean => readsContent(cwd, source);
  const sources = objectsOf(entry, 'sources', `${from}, site ${String(entry.id)},`, others(entry, ...SITE_KEYS));
  const content = sources.find((source) => source.enabled !== false && reads(source));
  return {
    unreadSources: unreadSources(inputs, content, sources),
    from,
    source: content ? takenOfContent(content) : {},
    site: takenOfSite(entry),
    ofServer: settingsOfServer(file, entry),
    retired: SITE_RETIRED.filter((key) => entry[key] !== undefined),
    impossible: [
      ...(content ? impossibleOfContent(content) : []),
      ...impossibleSources(sources, content, reads),
      ...unknownSettings(file, entry),
    ],
    changed,
  };
}

/** How a collection that reads content/ under another source id is aligned with the new site. */
const ALIGN =
  `the new site reads ${CONTENT}/ as the source "${NEW_SOURCE}". Use that id in both places: no "source" in the ` +
  `collection's "from" (or "source": "${NEW_SOURCE}"), and "id": "${NEW_SOURCE}" for the source of ${CONTENT}/ in ` +
  `${PROJECT_FILE}, so that \`${C} dev\` and the site read the same table`;

/**
 * Collections whose source the new site will not have under that id (the engine finds a collection's source by its
 * exact id: COLLECTION_SOURCE_UNKNOWN). A new site has one source, "content", for the pages of content/. A collection
 * that reads another source of the file, which an admin adds afterwards with its id, is not named here: that source
 * is named among the settings a new site cannot take.
 */
function unreadSources(
  inputs: readonly CollectionInput[],
  content: Json | undefined,
  sources: readonly Json[],
): string[] {
  const others = new Set(sources.filter((source) => source !== content).map((source) => source.id));
  const lines: string[] = [];
  for (const { file, source } of inputs) {
    if (source === NEW_SOURCE || others.has(source)) continue;
    const reads = content?.id === source ? `, the source of ${CONTENT}/ in ${PROJECT_FILE}` : ', which no source has';
    lines.push(`${file} reads the source "${source}"${reads}; ${ALIGN}`);
  }
  return lines;
}

const COLLECTIONS_HEAD = 'Collections of the code read a source the new site does not have under that id:';

/** The refusal: the settings a new site cannot take, then the collections that would not find their source. */
function refusalLines(from: string, impossible: readonly string[], unread: readonly string[]): string[] {
  const settings = impossible.length === 0 ? [] : [`A new site cannot take these settings of ${from}:`];
  const collections = unread.length === 0 ? [] : [COLLECTIONS_HEAD];
  return [
    ...settings,
    ...impossible.map((line) => `  ${line}`),
    ...(impossible.length > 0 ? [WITHOUT_SETTINGS] : []),
    ...collections,
    ...unread.map((line) => `  ${line}`),
    ...(unread.length > 0 ? [WITHOUT_SOURCES] : []),
    'Nothing was created. Pass --skip-settings to create it anyway; it still takes the settings it can.',
  ];
}

const RETIRED_SITEMAP = (from: string): string =>
  `Not taken from ${from}: "sitemap" is not a setting of a site any more. For a sitemap, write \`sitemap: true\` in ` +
  `site.yaml of the site code; the site's live address is set on the server.`;

const WITHOUT_SETTINGS = 'Without them the site can show other pages or addresses than this project.';
const WITHOUT_SOURCES = 'Their tables would not be found (COLLECTION_SOURCE_UNKNOWN) until the ids are aligned.';

/**
 * Stops on settings a new site cannot take and on collections that would not find their source, or with `skip` says
 * which settings it goes without and which collections read another source.
 */
export function checkProjectSettings(
  settings: ProjectSettings,
  { skip, say }: { skip: boolean; say: (line: string) => void },
): void {
  const { from, impossible, unreadSources: unread, ofServer, changed } = settings;
  if (changed) say(`The settings come from ${from}, not from the changed file in this folder.`);
  if (settings.retired.includes('sitemap')) say(RETIRED_SITEMAP(from));
  if (ofServer.length > 0)
    say(`Not taken from ${from}, because the server's owner sets them: ${ofServer.join(', ')}.`);
  if (impossible.length + unread.length === 0) return;
  if (!skip) throw new ConnectRefused(refusalLines(from, impossible, unread).join('\n'));
  const lines = impossible.map((line) => `  ${line}`);
  if (lines.length > 0) for (const line of [`Not on the new site (${from}):`, ...lines]) say(line);
  if (unread.length > 0) for (const line of [COLLECTIONS_HEAD, ...unread.map((each) => `  ${each}`)]) say(line);
}

interface StoredSource extends Json {
  id?: unknown;
  plugin?: unknown;
}

/** One setting to put on the site: its path for `site set`, its name for people, its value. */
interface Change {
  path: string;
  name: string;
  value: unknown;
}

const nameOf = (key: string, value: unknown): string => {
  if (key !== 'mappings' || !Array.isArray(value)) return key;
  return `mappings (${value.length} rule${value.length === 1 ? '' : 's'})`;
};

function changesOf(settings: ProjectSettings, entry: Json, index: number): Change[] {
  const source = (entry.sources as StoredSource[])[index];
  const ofSource = Object.entries(settings.source)
    .filter(([key, value]) => !isDeepStrictEqual(source[key], value))
    .map(([key, value]) => ({ path: `sources.${index}.${key}`, name: nameOf(key, value), value }));
  const ofSite = Object.entries(settings.site)
    .filter(([key, value]) => !isDeepStrictEqual(entry[key], value))
    .map(([key, value]) => ({ path: key, name: key, value }));
  return [...ofSource, ...ofSite];
}

/** The entry with the project's settings on it. */
function withSettings(settings: ProjectSettings, entry: Json, index: number): Json {
  const sources = (entry.sources as StoredSource[]).map((source, at) =>
    at === index ? { ...source, ...settings.source } : source,
  );
  return { ...entry, ...settings.site, sources };
}

/** A value in single quotes for a POSIX shell. */
const quoted = (value: unknown): string => `'${JSON.stringify(value).replaceAll("'", `'\\''`)}'`;

function reasonOf(error: unknown): string {
  const coreError = (error as { coreError?: { code: string; message: string; fields?: Array<{ message: string }> } })
    .coreError;
  if (!coreError) throw error;
  const fields = (coreError.fields ?? []).map((field) => `  ${field.message}`);
  return [`${coreError.code}: ${coreError.message}`, ...fields].join('\n');
}

function notTaken(site: string, from: string, changes: readonly Change[], reason: string): string[] {
  return [
    `The site ${site} exists and this folder is linked to it, but it does not have these settings of ${from}:`,
    reason,
    'Its pages can fail or get other addresses until they are set. Solve the problem, then run:',
    ...changes.map((change) => `  ${C} site set --site ${site} ${change.path} ${quoted(change.value)}`),
  ];
}

const hasSettings = ({ source, site }: ProjectSettings): boolean =>
  Object.keys(source).length + Object.keys(site).length > 0;

/**
 * Puts the taken settings on the created site and says which. False when that failed: then it says why, and the
 * commands that set them.
 */
export async function applyProjectSettings(
  core: CoreCaller,
  site: string,
  settings: ProjectSettings,
  say: { out: (line: string) => void; err: (line: string) => void },
): Promise<boolean> {
  if (!hasSettings(settings)) return true;
  // Until the entry is read: a new site has one source, the one for content/.
  let changes = changesOf(settings, { sources: [{}] }, 0);
  try {
    const { entry, revision } = await core.sites.get({ site });
    const sources = Array.isArray(entry.sources) ? (entry.sources as StoredSource[]) : [];
    const index = sources.findIndex((source) => source.plugin === PUSHED);
    if (index === -1) throw new ConnectRefused(`The new site has no source for ${CONTENT}/ (${PUSHED}).`);
    changes = changesOf(settings, entry, index);
    if (changes.length === 0) return true;
    await core.sites.update({ site, expect: { revision }, entry: withSettings(settings, entry, index) });
  } catch (error) {
    const reason = error instanceof ConnectRefused ? error.message : reasonOf(error);
    for (const line of notTaken(site, settings.from, changes, reason)) say.err(line);
    return false;
  }
  say.out(`Settings from ${settings.from}: ${changes.map((change) => change.name).join(', ')}.`);
  return true;
}

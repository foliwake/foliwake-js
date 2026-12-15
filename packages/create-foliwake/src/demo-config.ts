// create-foliwake: whether a demo's foliwake.config.json can show the demo with `foliwake dev`, without an account.
// The engine owns the format and checks the whole of it; no package has its rules. A demo needs a small part, the one
// that create writes itself (files.ts): one site, its code in the folder, its pages in local Markdown folders. Only
// that part is accepted, so a downloaded configuration can name no server, storage, credential or outside folder.
import path from 'node:path';

import { type JsonObject, isObject } from './demo-files.js';

const SITE_KEYS = ['id', 'code', 'sources', 'files'];
const SOURCE_KEYS = ['id', 'plugin', 'owns', 'settings', 'mappings'];
const PLUGIN = 'local-markdown';

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isListOf = (value: unknown, isItem: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length > 0 && value.every(isItem);
const isAddress = (value: unknown): boolean => isText(value) && value.startsWith('/');
const isMapping = (value: unknown): boolean => isObject(value) && isText(value.match) && isAddress(value.path);

function unknownKey(value: JsonObject, known: readonly string[], where = ''): string | undefined {
  const key = Object.keys(value).find((each) => !known.includes(each));
  return key === undefined ? undefined : `unknown key "${where}${key}"`;
}

/** Whether `root` is a folder of the project with a page in it. */
function holdsPages(root: unknown, files: readonly string[]): boolean {
  if (!isText(root)) return false;
  const folder = path.posix.join(root, '/');
  return files.some((file) => file.startsWith(folder) && file.endsWith('.md'));
}

function sourceProblem(source: unknown, where: string, files: readonly string[]): string | undefined {
  if (!isObject(source)) return `${where} must be an object`;
  const { id, plugin, owns, settings, mappings } = source;
  if (!isText(id)) return `${where}: "id" must be a text`;
  if (plugin !== PLUGIN) return `${where}: "plugin" must be "${PLUGIN}"`;
  if (!isListOf(owns, isAddress)) return `${where}: "owns" must be a list of addresses`;
  if (mappings !== undefined && !isListOf(mappings, isMapping)) {
    return `${where}: "mappings" must be a list of { "match", "path" }`;
  }
  if (!isObject(settings) || !holdsPages(settings.root, files)) {
    return `${where}: "settings.root" must be a folder of the demo with pages`;
  }
  return unknownKey(source, SOURCE_KEYS, `${where}.`);
}

/** Why the configuration cannot show a project with these files; undefined when it can. */
export function demoConfigProblem(config: JsonObject, files: readonly string[]): string | undefined {
  if (config.version !== 1) return '"version" must be 1';
  if (!Array.isArray(config.sites) || config.sites.length !== 1) return '"sites" must list exactly one site';
  const site: unknown = config.sites[0];
  if (!isObject(site)) return 'sites[0] must be an object';
  if (!isObject(site.code) || site.code.root !== '.' || Object.keys(site.code).length !== 1) {
    return '"code" must be { "root": "." }';
  }
  if (site.files !== undefined && !isObject(site.files)) return '"files" must be an object';
  if (!isListOf(site.sources, () => true)) return '"sources" must be a list';
  const sources = site.sources as unknown[];
  const problems = sources.map((source, at) => sourceProblem(source, `sources[${at}]`, files));
  return (
    problems.find((problem) => problem !== undefined) ??
    unknownKey(config, ['version', 'sites']) ??
    unknownKey(site, SITE_KEYS, 'sites[0].')
  );
}

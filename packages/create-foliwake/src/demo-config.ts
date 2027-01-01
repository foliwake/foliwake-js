// create-foliwake: whether a demo's foliwake.config.json can show the demo with `foliwake dev`, without an account.
// The engine owns the format (its src/sites/config.ts and src/sources/), and no package has its rules. So only a small
// part of the format is accepted, every key of it checked, and all of it valid for the engine: one site, its code in
// the folder, all pages from one local Markdown folder, and simple rules for their addresses. Such a file can name no
// server, storage, credential or outside folder. A demo that needs more needs a change here first.
//
// The setting `collections` is taken as the engine takes it: absent, or `{}` to read the tables of the site's
// collections (`models/` and `collections/`, which are code and copied as such).
//
// One rule may keep a file from being a page, `{ "match": "showroom.md", "ignore": true }` as the engine writes it,
// but only a file that the demo leaves out (template.json). A copy does not get that rule: it names no file it lacks.
import { type JsonObject, isObject } from './demo-files.js';

const FILE_KINDS = ['indexed', 'text'];
const SOURCE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const PLUGIN = 'local-markdown';

const MAX_RULES = 50;
const MAX_MATCH = 300;
const MAX_ADDRESS = 200;
const MAX_ROOT = 200;
/** A capture: what stands in its place in a file's path can be used in the address. */
const NAME = '\\{[a-z][a-z0-9_]{0,31}\\}';
// Paths are split at "/" and each part is checked alone, as it is written: nothing is normalized first, because the
// engine gets the text as it is. No expression can match one part in two ways, so a long wrong text fails at once.
const FOLDER_PART = /^[\w-][\w.-]*$/;
const MATCH_PART = new RegExp(`^(?!\\.)(?:[\\w.-]+|[\\w.-]*${NAME}[\\w.-]*)$`);
const ADDRESS_PART = new RegExp(`^(?:[a-z0-9]+(?:[-_][a-z0-9]+)*|${NAME})$`);
/** The first parts of the engine's own routes. */
const RESERVED = ['media', 'components', 'scripts', 'styles', 'code', 'references', 'editor'];

type Problem = string | undefined;

/** The files of a demo: those a copy gets, and those it leaves out. */
interface DemoPaths {
  kept: readonly string[];
  leftOut: readonly string[];
}

/** The first key that does not belong to an object. */
function unknownKey(value: JsonObject, known: readonly string[], where = ''): Problem {
  const key = Object.keys(value).find((each) => !known.includes(each));
  return key === undefined ? undefined : `unknown key "${where}${key}"`;
}

const isAtMost = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length <= length;

const isMatch = (value: unknown): value is string =>
  isAtMost(value, MAX_MATCH) && value.endsWith('.md') && value.split('/').every((part) => MATCH_PART.test(part));

function isAddress(value: unknown): value is string {
  if (!isAtMost(value, MAX_ADDRESS) || !value.startsWith('/')) return false;
  if (value === '/') return true;
  const parts = value.slice(1).split('/');
  return !RESERVED.includes(parts[0]) && parts.every((part) => ADDRESS_PART.test(part));
}

const capturesIn = (text: string): string[] => text.match(new RegExp(NAME, 'g')) ?? [];

/** A rule with "ignore": its documents are no pages. */
const isIgnoreRule = (rule: unknown): rule is JsonObject => isObject(rule) && 'ignore' in rule;

/** An "ignore" rule names one Markdown file of the pages' folder, and the demo leaves that file out. */
function ignoreRuleProblem(rule: JsonObject, where: string, folder: string, leftOut: readonly string[]): Problem {
  const { match, ignore } = rule;
  if (ignore !== true) return `${where}: "ignore" can only be true`;
  if (!isMatch(match) || capturesIn(match).length > 0) {
    return `${where}: an "ignore" rule must name one Markdown file, such as "notes.md"`;
  }
  if (!leftOut.includes(`${folder}/${match}`)) {
    return `${where}: "${match}" is ignored, so the demo must leave out ${folder}/${match} (template.json)`;
  }
  return unknownKey(rule, ['match', 'ignore'], `${where}.`);
}

function pageRuleProblem(rule: JsonObject, where: string): Problem {
  const { match, path: address } = rule;
  if (!isMatch(match)) {
    return `${where}: "match" must be the path of Markdown files, such as "{page}.md"`;
  }
  if (!isAddress(address)) {
    return `${where}: "path" must be a page address, such as "/{page}"`;
  }
  const captures = capturesIn(match);
  const twice = captures.find((name, at) => captures.indexOf(name) !== at);
  if (twice !== undefined) return `${where}: "match" names ${twice} twice`;
  const unnamed = capturesIn(address).find((name) => !captures.includes(name));
  if (unnamed !== undefined) return `${where}: "path" uses ${unnamed}, which "match" does not name`;
  return unknownKey(rule, ['match', 'path'], `${where}.`);
}

function ruleProblem(rule: unknown, where: string, folder: string, leftOut: readonly string[]): Problem {
  if (!isObject(rule)) return `${where} must be an object`;
  if (isIgnoreRule(rule)) return ignoreRuleProblem(rule, where, folder, leftOut);
  return pageRuleProblem(rule, where);
}

function mappingsProblem(mappings: unknown, where: string, folder: string, leftOut: readonly string[]): Problem {
  if (mappings === undefined) return undefined;
  if (!Array.isArray(mappings) || mappings.length === 0 || mappings.length > MAX_RULES) {
    return `${where}: "mappings" must be a list of 1 to ${MAX_RULES} rules`;
  }
  const matches = new Set<unknown>();
  for (const [at, rule] of (mappings as unknown[]).entries()) {
    const here = `${where}.mappings[${at}]`;
    const problem = ruleProblem(rule, here, folder, leftOut);
    if (problem) return problem;
    const { match } = rule as JsonObject;
    if (matches.has(match)) return `${here}: "match" is the same as in an earlier rule`;
    matches.add(match);
  }
  if (mappings.every(isIgnoreRule)) return `${where}: "mappings" must have a rule with "path"`;
  return undefined;
}

/** The site as a copy gets it: without the "ignore" rules, whose files the copy does not have. */
export function withoutIgnoreRules(site: JsonObject): JsonObject {
  const [source] = site.sources as [JsonObject];
  const { mappings } = source;
  if (!Array.isArray(mappings)) return site;
  const pageRules = mappings.filter((rule) => !isIgnoreRule(rule));
  return { ...site, sources: [{ ...source, mappings: pageRules }] };
}

/** `content` for a root written `content` or `./content`. */
const folderOf = (root: string): string => (root.startsWith('./') ? root.slice(2) : root);

/** Whether `root` is a folder of the project, written `content` or `./content`, with a page in it. */
function holdsPages(root: unknown, files: readonly string[]): root is string {
  if (!isAtMost(root, MAX_ROOT)) return false;
  const folder = folderOf(root);
  if (!folder.split('/').every((part) => FOLDER_PART.test(part))) return false;
  return files.some((file) => file.startsWith(`${folder}/`) && file.endsWith('.md'));
}

function sourceProblem(source: unknown, { kept, leftOut }: DemoPaths): Problem {
  const where = 'sources[0]';
  if (!isObject(source)) return `${where} must be an object`;
  const { id, plugin, owns, settings, mappings } = source;
  if (typeof id !== 'string' || !SOURCE_ID.test(id)) {
    return `${where}: "id" must be at most 40 lowercase letters, digits and "-", starting with a letter`;
  }
  if (plugin !== PLUGIN) return `${where}: "plugin" must be "${PLUGIN}"`;
  if (!Array.isArray(owns) || owns.length !== 1 || owns[0] !== '/') return `${where}: "owns" must be ["/"]`;
  if (!isObject(settings) || !holdsPages(settings.root, kept)) {
    return `${where}: "settings.root" must be a folder of the demo with pages`;
  }
  return (
    unknownKey(settings, ['root'], `${where}.settings.`) ??
    mappingsProblem(mappings, where, folderOf(settings.root), leftOut) ??
    unknownKey(source, ['id', 'plugin', 'owns', 'settings', 'mappings'], `${where}.`)
  );
}

function filesProblem(files: unknown): Problem {
  if (files === undefined) return undefined;
  if (!isObject(files)) return '"files" must be an object';
  const { allow = [] } = files;
  const isKnown = Array.isArray(allow) && allow.every((kind) => FILE_KINDS.includes(kind));
  if (!isKnown) return `"files.allow" must be a list of: ${FILE_KINDS.join(', ')}`;
  return unknownKey(files, ['allow'], 'files.');
}

/** The engine's rule (its src/sites/collections-setting.ts): absent, or `{}`. */
function collectionsProblem(collections: unknown): Problem {
  if (collections === undefined) return undefined;
  if (isObject(collections) && Object.keys(collections).length === 0) return undefined;
  return '"collections" must be {} (it turns the reading of collection tables on)';
}

/** Why the configuration cannot show a project with these files; undefined when it can. */
export function demoConfigProblem(
  config: JsonObject,
  files: readonly string[],
  leftOut: readonly string[] = [],
): Problem {
  if (config.version !== 1) return '"version" must be 1';
  if (!Array.isArray(config.sites) || config.sites.length !== 1) return '"sites" must list exactly one site';
  const site: unknown = config.sites[0];
  if (!isObject(site)) return 'sites[0] must be an object';
  if (!isObject(site.code) || site.code.root !== '.' || Object.keys(site.code).length !== 1) {
    return '"code" must be { "root": "." }';
  }
  if (!Array.isArray(site.sources) || site.sources.length !== 1) return '"sources" must list exactly one source';
  return (
    filesProblem(site.files) ??
    collectionsProblem(site.collections) ??
    sourceProblem(site.sources[0], { kept: files, leftOut }) ??
    unknownKey(config, ['version', 'sites']) ??
    unknownKey(site, ['id', 'code', 'sources', 'files', 'collections'], 'sites[0].')
  );
}

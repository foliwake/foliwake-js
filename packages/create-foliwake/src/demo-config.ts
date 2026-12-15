// create-foliwake: whether a demo's foliwake.config.json can show the demo with `foliwake dev`, without an account.
// The engine owns the format (its src/sites/config.ts and src/sources/), and no package has its rules. So only a small
// part of the format is accepted, every key of it checked, and all of it valid for the engine: one site, its code in
// the folder, all pages from one local Markdown folder, and simple rules for their addresses. Such a file can name no
// server, storage, credential or outside folder. A demo that needs more needs a change here first.
import path from 'node:path';

import { type JsonObject, isObject } from './demo-files.js';

const FILE_KINDS = ['indexed', 'text'];
const SOURCE_ID = /^[a-z][a-z0-9-]{0,39}$/;
const PLUGIN = 'local-markdown';

const MAX_RULES = 50;
const MAX_MATCH = 300;
const MAX_ADDRESS = 200;
/** A capture: what stands in its place in a file's path can be used in the address. */
const NAME = '\\{[a-z][a-z0-9_]{0,31}\\}';
/** One part of a path: plain text with at most one capture. */
const PART = `(?=[^/])[\\w.-]*(?:${NAME})?[\\w.-]*`;
const MATCH = new RegExp(`^${PART}(?:/${PART})*(?<=\\.md)$`);
const WORD = '[a-z0-9]+(?:[-_][a-z0-9]+)*';
const ADDRESS = new RegExp(`^(?:/|(?:/(?:${WORD}|${NAME}))+)$`);
/** The engine's own routes. */
const RESERVED = /^\/(?:media|components|scripts|styles|code|references|editor)(?:\/|$)/;

type Problem = string | undefined;

/** The first key that does not belong to an object. */
function unknownKey(value: JsonObject, known: readonly string[], where = ''): Problem {
  const key = Object.keys(value).find((each) => !known.includes(each));
  return key === undefined ? undefined : `unknown key "${where}${key}"`;
}

const isAtMost = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length <= length;

const capturesIn = (text: string): string[] => text.match(new RegExp(NAME, 'g')) ?? [];

function ruleProblem(rule: unknown, where: string): Problem {
  if (!isObject(rule)) return `${where} must be an object`;
  const { match, path: address } = rule;
  if (!isAtMost(match, MAX_MATCH) || !MATCH.test(match)) {
    return `${where}: "match" must be the path of Markdown files, such as "{page}.md"`;
  }
  if (!isAtMost(address, MAX_ADDRESS) || !ADDRESS.test(address) || RESERVED.test(address)) {
    return `${where}: "path" must be a page address, such as "/{page}"`;
  }
  const captures = capturesIn(match);
  const twice = captures.find((name, at) => captures.indexOf(name) !== at);
  if (twice !== undefined) return `${where}: "match" names ${twice} twice`;
  const unnamed = capturesIn(address).find((name) => !captures.includes(name));
  if (unnamed !== undefined) return `${where}: "path" uses ${unnamed}, which "match" does not name`;
  return unknownKey(rule, ['match', 'path'], `${where}.`);
}

function mappingsProblem(mappings: unknown, where: string): Problem {
  if (mappings === undefined) return undefined;
  if (!Array.isArray(mappings) || mappings.length === 0 || mappings.length > MAX_RULES) {
    return `${where}: "mappings" must be a list of 1 to ${MAX_RULES} rules`;
  }
  const matches = new Set<unknown>();
  for (const [at, rule] of (mappings as unknown[]).entries()) {
    const here = `${where}.mappings[${at}]`;
    const problem = ruleProblem(rule, here);
    if (problem) return problem;
    const { match } = rule as JsonObject;
    if (matches.has(match)) return `${here}: "match" is the same as in an earlier rule`;
    matches.add(match);
  }
  return undefined;
}

/** Whether `root` is a folder of the project with a page in it. */
function holdsPages(root: unknown, files: readonly string[]): boolean {
  if (typeof root !== 'string' || root === '') return false;
  const folder = path.posix.join(root, '/');
  return files.some((file) => file.startsWith(folder) && file.endsWith('.md'));
}

function sourceProblem(source: unknown, files: readonly string[]): Problem {
  const where = 'sources[0]';
  if (!isObject(source)) return `${where} must be an object`;
  const { id, plugin, owns, settings, mappings } = source;
  if (typeof id !== 'string' || !SOURCE_ID.test(id)) {
    return `${where}: "id" must be at most 40 lowercase letters, digits and "-", starting with a letter`;
  }
  if (plugin !== PLUGIN) return `${where}: "plugin" must be "${PLUGIN}"`;
  if (!Array.isArray(owns) || owns.length !== 1 || owns[0] !== '/') return `${where}: "owns" must be ["/"]`;
  if (!isObject(settings) || !holdsPages(settings.root, files)) {
    return `${where}: "settings.root" must be a folder of the demo with pages`;
  }
  return (
    unknownKey(settings, ['root'], `${where}.settings.`) ??
    mappingsProblem(mappings, where) ??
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

/** Why the configuration cannot show a project with these files; undefined when it can. */
export function demoConfigProblem(config: JsonObject, files: readonly string[]): Problem {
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
    sourceProblem(site.sources[0], files) ??
    unknownKey(config, ['version', 'sites']) ??
    unknownKey(site, ['id', 'code', 'sources', 'files'], 'sites[0].')
  );
}

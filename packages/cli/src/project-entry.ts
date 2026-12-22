// One site's entry of the project file, checked as far as a new site needs it: the lists are lists, and every key is
// one the engine knows, also inside the settings. A key it does not know would make the server refuse the settings
// after the site exists, so it is found here, before anything is created.
import { ConnectRefused } from './connect-choices.js';
import { type Json, isObject } from './project-file.js';

/** The keys of the settings that are objects. */
const NESTED: Readonly<Record<string, readonly string[]>> = {
  media: ['resize', 'cdnBase', 'loading'],
  sitemap: ['origin'],
  files: ['maxReleaseBytes', 'allow', 'limits'],
  data: ['maxReleaseBytes', 'allow'],
};
const LIMIT_KEYS = ['maxBytes'];
const RULE_KEYS = ['match', 'path', 'metadata', 'ignore', 'note'];

/** A setting without the keys the engine does not know, and the names of those keys. */
export interface Known {
  /** Undefined: nothing is left to take. */
  value: unknown;
  unknown: string[];
  /** Known settings that are lost with them, and why, one line each. */
  lost?: string[];
}

/** `value` with `keys` only; anything but an object is the server's to judge. */
function only(value: unknown, keys: readonly string[], name: string): Known {
  if (!isObject(value)) return { value, unknown: [] };
  const entries = Object.entries(value);
  return {
    value: Object.fromEntries(entries.filter(([key]) => keys.includes(key))),
    unknown: entries.filter(([key]) => !keys.includes(key)).map(([key]) => `${name}.${key}`),
  };
}

const isEmpty = (value: unknown): boolean => isObject(value) && Object.keys(value).length === 0;

/** `files.limits`: a limit for each kind of file. Which kinds there are is the server's to judge. */
function knownLimits(files: Json): Known {
  if (!isObject(files.limits)) return { value: files, unknown: [] };
  const kinds = Object.entries(files.limits).map(
    ([kind, limit]) => [kind, only(limit, LIMIT_KEYS, `files.limits.${kind}`)] as const,
  );
  const left = kinds.filter(([, { value, unknown }]) => unknown.length === 0 || !isEmpty(value));
  const { limits: _given, ...rest } = files;
  const limits = Object.fromEntries(left.map(([kind, limit]) => [kind, limit.value]));
  const value = left.length === 0 && kinds.length > 0 ? rest : { ...rest, limits };
  return { value, unknown: kinds.flatMap(([, limit]) => limit.unknown) };
}

/** `media` without a half of its one pair: a CDN that resizes and its address need each other. */
function validMedia(left: Json): Pick<Known, 'value' | 'lost'> {
  const { resize, cdnBase, ...rest } = left;
  if (resize === 'cdn' && cdnBase === undefined) return { value: rest, lost: ['media.resize: needs media.cdnBase'] };
  if (resize !== 'cdn' && cdnBase !== undefined) {
    const engine = resize === undefined ? {} : { resize };
    return { value: { ...engine, ...rest }, lost: ['media.cdnBase: needs media.resize "cdn"'] };
  }
  return { value: left };
}

/**
 * What a setting still says once its unknown keys are gone; nothing when the server would not take the rest: a sitemap
 * needs its origin. (`files` without keys is valid: it turns data files on.)
 */
function valid(name: string, left: Json): Pick<Known, 'value' | 'lost'> {
  const media = name === 'media' ? validMedia(left) : { value: left };
  return name !== 'data' && isEmpty(media.value) ? { ...media, value: undefined } : media;
}

/**
 * `collections`: absent, or `{}` to read the tables of the site's collections (the engine's
 * src/sites/collections-setting.ts). It is one opt-in, taken whole or not at all: a value with keys is never cut
 * down to `{}`, which would turn on what the engine refuses. Its keys are named as unknown; another value is lost.
 */
function knownCollections(setting: unknown): Known {
  if (setting === undefined || isEmpty(setting)) return { value: setting, unknown: [] };
  if (isObject(setting)) return { value: undefined, unknown: only(setting, [], 'collections').unknown };
  const why = 'collections: must be {} (it turns the reading of collection tables on)';
  return { value: undefined, unknown: [], lost: [why] };
}

/** A site setting (`media`, `files`, …) without its unknown keys, and without what is not valid without them. */
export function knownSetting(name: string, setting: unknown): Known {
  if (name === 'collections') return knownCollections(setting);
  const keys = NESTED[name];
  if (!keys) return { value: setting, unknown: [] };
  const own = only(setting, keys, name);
  if (!isObject(own.value)) return own;
  if (name !== 'files') return own.unknown.length === 0 ? own : { ...own, ...valid(name, own.value) };
  const limits = knownLimits(own.value);
  return { value: limits.value, unknown: [...own.unknown, ...limits.unknown] };
}

/** The unknown keys of the address rules. A rule without one of its keys is another rule, so none is cut out. */
export function unknownInRules(mappings: unknown): string[] {
  if (!Array.isArray(mappings)) return [];
  return mappings.flatMap((rule, index) => only(rule, RULE_KEYS, `mappings[${index}]`).unknown);
}

/** The objects of a list the engine needs (`sites`, `sources`); refused when it is missing, empty or holds others. */
export function objectsOf(owner: Json, key: string, from: string, unknown: readonly string[] = []): Json[] {
  const list = owner[key];
  if (Array.isArray(list) && list.length > 0 && list.every(isObject)) return list;
  const hint = unknown.length > 0 ? ` It has the unknown settings ${unknown.join(', ')}.` : '';
  throw new ConnectRefused(`${from} has no list "${key}" with at least one entry.${hint} Nothing was created.`);
}

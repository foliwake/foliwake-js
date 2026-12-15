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

/**
 * What a setting still says once its unknown keys are gone; undefined when that is nothing the server would take: a
 * sitemap needs its origin, and a CDN that resizes and its address need each other. (`files` without keys is valid: it
 * turns data files on.)
 */
function valid(name: string, left: Json): Json | undefined {
  if (name === 'sitemap') return left.origin === undefined ? undefined : left;
  if (name !== 'media') return left;
  const { resize, cdnBase, ...rest } = left;
  const whole = (resize === 'cdn') === (cdnBase !== undefined);
  const media = whole ? left : rest;
  return isEmpty(media) ? undefined : media;
}

/** A site setting (`media`, `files`, …) without its unknown keys, and without what is not valid without them. */
export function knownSetting(name: string, setting: unknown): Known {
  const keys = NESTED[name];
  if (!keys) return { value: setting, unknown: [] };
  const own = only(setting, keys, name);
  if (!isObject(own.value)) return own;
  if (name !== 'files') return own.unknown.length === 0 ? own : { ...own, value: valid(name, own.value) };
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

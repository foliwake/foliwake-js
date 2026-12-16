// The check of `foliwake index build` that no row holds a credential: each value is compared with the values of the
// credential variables that the site configuration names. The engine has the same check (its src/tabular/
// site-secrets.ts) with the configuration of a whole server behind it; a project folder needs less:
//   - every variable named under a key ending in `Env`, anywhere in the file, and in the `credentials` of a source;
//   - the variables a storage without key names uses.
// That is every name the engine would find, or more. Their values come from the environment of this command. What is
// stored on a server is not known here. Values are only compared; none is printed.
import { readFile } from 'node:fs/promises';

import type { LeaksSecret } from '../tabular-core/index.js';
import { ConfigError } from './config-file.js';

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;
/** Keys that name a credential variable: accessKeyEnv, previewTokenEnv, purgeTokenEnv … */
const CREDENTIAL_KEY = /Env$/;
const STORAGE_DEFAULTS = [
  'FOLIWAKE_S3_ACCESS_KEY',
  'FOLIWAKE_S3_SECRET_KEY',
  'FOLIWAKE_STORAGE_ACCESS_KEY_ID',
  'FOLIWAKE_STORAGE_SECRET_ACCESS_KEY',
];
/** Shorter values occur in ordinary text: they are refused as a whole value only. */
const ANYWHERE_MIN = 3;

export interface SiteSecrets {
  leaksSecret: LeaksSecret | null;
  /** One line for people: what was compared, never a value. */
  summary: string;
}

/** A configuration that would weaken the check without a word. */
class Malformed extends Error {}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** What a `credentials` field holds; anything but names by key would hide them from the check. */
function credentialMap(value: unknown): JsonObject {
  if (isObject(value)) return value;
  throw new Malformed('"credentials" must be an object of names of environment variables');
}

/** Every value of the file that must be the name of a credential variable, with its key. */
function* namedIn(value: unknown): Generator<[key: string, name: unknown]> {
  if (Array.isArray(value)) for (const item of value) yield* namedIn(item);
  if (!isObject(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (CREDENTIAL_KEY.test(key)) yield [key, inner];
    else if (key === 'credentials') yield* Object.entries(credentialMap(inner));
    else yield* namedIn(inner);
  }
}

/** Whether a site's storage names no key variables, so that the default ones are used. A local folder needs none. */
function usesDefaults({ storage }: JsonObject): boolean {
  if (storage === undefined) return false;
  if (!isObject(storage)) throw new Malformed('"storage" must be an object');
  const { accessKeyEnv, secretKeyEnv, endpoint } = storage;
  if ((accessKeyEnv === undefined) !== (secretKeyEnv === undefined)) {
    throw new Malformed('declare both "storage.accessKeyEnv" and "storage.secretKeyEnv", or neither');
  }
  const isLocalFolder = typeof endpoint === 'string' && endpoint.startsWith('file:');
  return accessKeyEnv === undefined && !isLocalFolder;
}

/** The sites of a configuration, each an object: another shape could hide a credential from the check. */
function sitesOf({ sites = [] }: JsonObject): JsonObject[] {
  if (Array.isArray(sites) && sites.every(isObject)) return sites;
  throw new Malformed('"sites" must be a list of objects');
}

/** The credential variables a configuration names. What cannot be read as names stops the build. */
export function credentialNames(config: JsonObject): Set<string> {
  const names = new Set<string>();
  for (const [key, name] of namedIn(config)) {
    if (typeof name !== 'string' || !ENV_NAME.test(name)) {
      throw new Malformed(`"${key}" must be the name of an environment variable, never the secret itself`);
    }
    names.add(name);
  }
  if (sitesOf(config).filter(usesDefaults).length > 0) STORAGE_DEFAULTS.forEach((name) => names.add(name));
  return names;
}

const IN_DATABASE =
  'this is the configuration of a server, which keeps its sites and their credentials in a database. This command ' +
  'cannot check rows against them: run the build in a folder without this file, or run it on the server';

async function readConfig(file: string): Promise<JsonObject> {
  const text = await readFile(file, 'utf8');
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    throw new ConfigError(file, 'not JSON');
  }
  if (!isObject(config)) throw new ConfigError(file, 'not a JSON object');
  if (config.siteStore !== undefined) throw new ConfigError(file, IN_DATABASE);
  return config;
}

function namesOf(config: JsonObject, file: string): Set<string> {
  try {
    return credentialNames(config);
  } catch (error) {
    throw error instanceof Malformed ? new ConfigError(file, error.message) : error;
  }
}

/** Whether a text holds one of the values: a long one anywhere in it, a short one as the whole text. */
export function secretMatcher(values: readonly string[]): LeaksSecret {
  const long = values.filter((value) => value.length >= ANYWHERE_MIN);
  const short = new Set(values.filter((value) => value.length < ANYWHERE_MIN));
  return (text) => short.has(text) || long.some((value) => text.includes(value));
}

/** The secret check of a build, with the configuration file the command chose (none: no secret check). */
export async function siteSecrets(file: string | undefined, env = process.env): Promise<SiteSecrets> {
  if (file === undefined) return { leaksSecret: null, summary: 'no secret check: no site configuration here' };
  const names = namesOf(await readConfig(file), file);
  const found = [...names].map((name) => env[name]).filter((value) => value !== undefined && value !== '');
  const values = [...new Set(found as string[])];
  const summary = `secret check: ${values.length} credential value(s) of ${file}`;
  return { leaksSecret: secretMatcher(values), summary };
}

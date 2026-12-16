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

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Every value of the file that must be the name of a credential variable, with its key. */
function* namedIn(value: unknown): Generator<[key: string, name: unknown]> {
  if (Array.isArray(value)) for (const item of value) yield* namedIn(item);
  if (!isObject(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (CREDENTIAL_KEY.test(key)) yield [key, inner];
    else if (key === 'credentials' && isObject(inner)) yield* Object.entries(inner);
    else yield* namedIn(inner);
  }
}

const usesDefaults = ({ storage }: JsonObject): boolean => {
  if (!isObject(storage) || storage.accessKeyEnv !== undefined) return false;
  return !(typeof storage.endpoint === 'string' && storage.endpoint.startsWith('file:'));
};

/** The credential variables a configuration names. A name that is none stops the build: it would weaken the check. */
export function credentialNames(config: JsonObject, file: string): Set<string> {
  const names = new Set<string>();
  for (const [key, name] of namedIn(config)) {
    if (typeof name !== 'string' || !ENV_NAME.test(name)) {
      throw new ConfigError(file, `"${key}" must be the name of an environment variable, never the secret itself`);
    }
    names.add(name);
  }
  const sites = Array.isArray(config.sites) ? config.sites.filter(isObject) : [];
  if (sites.some(usesDefaults)) STORAGE_DEFAULTS.forEach((name) => names.add(name));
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

/** Whether a text holds one of the values: a long one anywhere in it, a short one as the whole text. */
export function secretMatcher(values: readonly string[]): LeaksSecret {
  const long = values.filter((value) => value.length >= ANYWHERE_MIN);
  const short = new Set(values.filter((value) => value.length < ANYWHERE_MIN));
  return (text) => short.has(text) || long.some((value) => text.includes(value));
}

/** The secret check of a build, with the configuration file the command chose (none: no secret check). */
export async function siteSecrets(file: string | undefined, env = process.env): Promise<SiteSecrets> {
  if (file === undefined) return { leaksSecret: null, summary: 'no secret check: no site configuration here' };
  const names = credentialNames(await readConfig(file), file);
  const found = [...names].map((name) => env[name]).filter((value) => value !== undefined && value !== '');
  const values = [...new Set(found as string[])];
  const summary = `secret check: ${values.length} credential value(s) of ${file}`;
  return { leaksSecret: secretMatcher(values), summary };
}

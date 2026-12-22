// What the update checks found, kept in the settings folder (`update-check.json`) so that each is made at most
// once a day: the latest version on npm, and the core API version of each server a command called.
// A file that cannot be read counts as empty; one that cannot be written is left as it is.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { configDir } from '../settings.js';

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface NpmCheck {
  /** When the registry was asked (ms since the epoch), answered or not. */
  checkedAt: number;
  latest: string | null;
}

export interface ServerCheck {
  checkedAt: number;
  /** The `api` of the server's `GET /api/version`; null when it did not answer one. */
  api: number | null;
}

export interface CheckCache {
  npm: NpmCheck | null;
  /** By server origin. */
  servers: Record<string, ServerCheck>;
}

export const cacheFile = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(configDir(env), 'update-check.json');

/** True when a check made at `checkedAt` is less than a day old (one from the future is not). */
export function isFresh(checkedAt: number | undefined, now: number): boolean {
  if (checkedAt === undefined) return false;
  return checkedAt <= now && now - checkedAt < CHECK_INTERVAL_MS;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function npmCheckOf(value: unknown): NpmCheck | null {
  if (!isObject(value) || typeof value.checkedAt !== 'number') return null;
  const latest = typeof value.latest === 'string' ? value.latest : null;
  return { checkedAt: value.checkedAt, latest };
}

function serverCheckOf(value: unknown): ServerCheck | null {
  if (!isObject(value) || typeof value.checkedAt !== 'number') return null;
  const api = typeof value.api === 'number' ? value.api : null;
  return { checkedAt: value.checkedAt, api };
}

function serverChecksOf(value: unknown): Record<string, ServerCheck> {
  if (!isObject(value)) return {};
  const entries = Object.entries(value).map(([origin, check]) => [origin, serverCheckOf(check)] as const);
  return Object.fromEntries(entries.filter((entry): entry is [string, ServerCheck] => entry[1] !== null));
}

export function readCheckCache(env: NodeJS.ProcessEnv = process.env): CheckCache {
  try {
    const parsed = JSON.parse(readFileSync(cacheFile(env), 'utf8')) as unknown;
    if (!isObject(parsed)) return { npm: null, servers: {} };
    return { npm: npmCheckOf(parsed.npm), servers: serverChecksOf(parsed.servers) };
  } catch {
    return { npm: null, servers: {} };
  }
}

/** Reads the file again, applies `change` and writes it whole (another command may have written meanwhile). */
export function updateCheckCache(change: (cache: CheckCache) => void, env: NodeJS.ProcessEnv = process.env): void {
  const file = cacheFile(env);
  const cache = readCheckCache(env);
  change(cache);
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    // A read-only settings folder: the check is made again next time.
  }
}

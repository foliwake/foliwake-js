// What the update checks found, kept in the settings folder (`update-check/`), one file per check: `npm.json` for
// the latest version on npm, `server-<hash>.json` for the core API version of each server a command called.
// One file per check means that two checks running at once never overwrite each other's answer.
// A check is claimed before it is launched: under a short exclusive lock, the file is read again and its attempt
// noted, so that commands running at once launch it only once a day. A file that cannot be read counts as
// missing; a folder that cannot be written gets no checks (claimCheck answers false).
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { configDir } from '../settings.js';

/** A check is made again when its last attempt is this old. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** An answer older than this is no longer shown, even when the checks since then failed. */
export const MAX_ANSWER_AGE_MS = 7 * CHECK_INTERVAL_MS;

/** A lock older than this was left by a process that ended while holding it. */
export const STALE_LOCK_MS = 10_000;

export type UpdateCheck = { kind: 'npm' } | { kind: 'server'; origin: string };

/** npm's latest version (a string), or a server's core API version (a number; null when it named none). */
export type CheckValue = string | number | null;

export interface CheckEntry {
  /** When the check was last launched (ms since the epoch), answered or not. */
  attemptedAt: number;
  /** When it was last answered; null when it never was. */
  answeredAt: number | null;
  /** The last answer; null when there is none. */
  value: CheckValue;
}

export const cacheFolder = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(configDir(env), 'update-check');

const originHash = (origin: string): string => createHash('sha256').update(origin).digest('hex').slice(0, 16);

/** The file of one check. */
export function entryFile(check: UpdateCheck, env: NodeJS.ProcessEnv = process.env): string {
  const name = check.kind === 'npm' ? 'npm.json' : `server-${originHash(check.origin)}.json`;
  return path.join(cacheFolder(env), name);
}

/** True when `at` is less than `maxAge` ago (a time in the future is not). */
export function isWithin(at: number | null | undefined, now: number, maxAge: number): boolean {
  if (at === null || at === undefined) return false;
  return at <= now && now - at < maxAge;
}

/** True when a check attempted at `attemptedAt` is less than a day old. */
export const isFresh = (attemptedAt: number | null | undefined, now: number): boolean =>
  isWithin(attemptedAt, now, CHECK_INTERVAL_MS);

/** The answer of an entry when it is recent enough to be shown; null otherwise. */
export function shownValue(entry: CheckEntry | null, now: number): CheckValue {
  if (entry === null || !isWithin(entry.answeredAt, now, MAX_ANSWER_AGE_MS)) return null;
  return entry.value;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const timeOrNull = (value: unknown): number | null => (typeof value === 'number' ? value : null);

function valueOf(check: UpdateCheck, value: unknown): CheckValue {
  if (check.kind === 'npm') return typeof value === 'string' ? value : null;
  return typeof value === 'number' ? value : null;
}

/** The entry in a parsed file, or null when it is not one (or belongs to another server). */
function entryOf(check: UpdateCheck, parsed: unknown): CheckEntry | null {
  if (!isObject(parsed) || typeof parsed.attemptedAt !== 'number') return null;
  if (check.kind === 'server' && parsed.origin !== check.origin) return null;
  const answeredAt = timeOrNull(parsed.answeredAt);
  return { attemptedAt: parsed.attemptedAt, answeredAt, value: valueOf(check, parsed.value) };
}

export function readEntry(check: UpdateCheck, env: NodeJS.ProcessEnv = process.env): CheckEntry | null {
  try {
    return entryOf(check, JSON.parse(readFileSync(entryFile(check, env), 'utf8')) as unknown);
  } catch {
    return null;
  }
}

/** Writes the whole file at once (a reader never sees half of it); false when it cannot be written. */
function writeEntry(check: UpdateCheck, entry: CheckEntry, env: NodeJS.ProcessEnv): boolean {
  const file = entryFile(check, env);
  const origin = check.kind === 'server' ? { origin: check.origin } : {};
  const temp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(temp, `${JSON.stringify({ ...origin, ...entry }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
    return true;
  } catch {
    return false;
  }
}

function lockIsStale(lock: string, now: number): boolean {
  try {
    return now - statSync(lock).mtimeMs > STALE_LOCK_MS;
  } catch {
    return false;
  }
}

/** Takes the lock of a check's file; false when another process holds it or it cannot be made. */
function takeLock(lock: string, now: number, retry = true): boolean {
  try {
    mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
    closeSync(openSync(lock, 'wx', 0o600));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !retry || !lockIsStale(lock, now)) return false;
    releaseLock(lock);
    return takeLock(lock, now, false);
  }
}

function releaseLock(lock: string): void {
  try {
    unlinkSync(lock);
  } catch {
    // Already gone.
  }
}

/**
 * Claims a check at `now`: true when it was not attempted in the last day and this process noted the attempt.
 * The caller then launches it. False when it is fresh, another process claims it, or the folder is read-only.
 */
export function claimCheck(check: UpdateCheck, now: number, env: NodeJS.ProcessEnv = process.env): boolean {
  const lock = `${entryFile(check, env)}.lock`;
  if (!takeLock(lock, now)) return false;
  try {
    const entry = readEntry(check, env);
    if (isFresh(entry?.attemptedAt, now)) return false;
    const kept = { answeredAt: entry?.answeredAt ?? null, value: entry?.value ?? null };
    return writeEntry(check, { attemptedAt: now, ...kept }, env);
  } finally {
    releaseLock(lock);
  }
}

/**
 * The outcome of a launched check: `answer` when it was answered (its value may be null: a server that names no
 * core API version), null when it failed, which keeps the earlier answer and its time.
 */
export function recordOutcome(
  check: UpdateCheck,
  answer: { value: CheckValue } | null,
  now: number,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (answer === null) return;
  const attemptedAt = readEntry(check, env)?.attemptedAt ?? now;
  writeEntry(check, { attemptedAt, answeredAt: now, value: answer.value }, env);
}

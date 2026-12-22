// What the update checks found, kept in the settings folder (`update-check/`): the latest version on npm, and the
// core API version of each server a command sent a request to.
// A check is made at most once per day slot (the UTC day of `now`). Each attempt has a file of its own, named after
// its check and slot (`npm-<slot>.json`, `server-<hash>-<slot>.json`). Claiming an attempt is creating its file
// exclusively, so only one process of all those running at once wins it, and there is no lock to recover. Only the
// worker launched for that attempt writes its answer into it. An attempt is not claimed when the same or a later slot
// already has a file (a clock that went back does not check again). A file more than one slot ahead of the clock
// (FUTURE_SLOTS) was made while the clock was wrong: it is ignored, and removed at the next claim, so that a clock
// once set far ahead does not stop the checks after it is corrected. The answer shown is the one of the latest
// answered slot, for at most MAX_ANSWER_AGE_MS. A folder that cannot be written gets no checks.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { configDir } from '../settings.js';

/** The length of a day slot: a check is made at most once in each. */
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** An answer older than this is no longer shown, even when the checks since then failed. */
export const MAX_ANSWER_AGE_MS = 7 * CHECK_INTERVAL_MS;

/** The newest attempt files kept of a check (a week of answers and today); older ones are removed at a claim. */
const KEPT_ATTEMPTS = 8;

/** Slots this far ahead of the clock still count (clocks of one computer differ a little); later ones do not. */
const FUTURE_SLOTS = 1;

export type UpdateCheck = { kind: 'npm' } | { kind: 'server'; origin: string };

/** npm's latest version (a string), or a server's core API version (a number; null when it named none). */
export type CheckValue = string | number | null;

export interface CheckAnswer {
  /** The day slot of the attempt that was answered. */
  slot: number;
  answeredAt: number;
  value: CheckValue;
}

export const cacheFolder = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(configDir(env), 'update-check');

/** The day slot of a time. */
export const slotOf = (now: number): number => Math.floor(now / CHECK_INTERVAL_MS);

const originHash = (origin: string): string => createHash('sha256').update(origin).digest('hex').slice(0, 16);

/** The start of the file names of a check's attempts. */
const stemOf = (check: UpdateCheck): string => (check.kind === 'npm' ? 'npm-' : `server-${originHash(check.origin)}-`);

/** The file of one attempt of a check. */
export function attemptFile(check: UpdateCheck, slot: number, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(cacheFolder(env), `${stemOf(check)}${slot}.json`);
}

/** The slots that have an attempt file of this check, newest first. */
function attemptSlots(check: UpdateCheck, env: NodeJS.ProcessEnv): number[] {
  const stem = stemOf(check);
  let names: string[];
  try {
    names = readdirSync(cacheFolder(env));
  } catch {
    return [];
  }
  const slots = names
    .filter((name) => name.startsWith(stem) && name.endsWith('.json'))
    .map((name) => Number(name.slice(stem.length, -'.json'.length)))
    .filter((slot) => Number.isSafeInteger(slot) && slot >= 0);
  return slots.sort((a, b) => b - a);
}

/** Whether a slot is no later than the clock allows (FUTURE_SLOTS). */
const plausible = (slot: number, now: number): boolean => slot <= slotOf(now) + FUTURE_SLOTS;

/** True when `at` is less than `maxAge` ago (a time in the future is not). */
export function isWithin(at: number | null | undefined, now: number, maxAge: number): boolean {
  if (at === null || at === undefined) return false;
  return at <= now && now - at < maxAge;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function valueOf(check: UpdateCheck, value: unknown): CheckValue {
  if (check.kind === 'npm') return typeof value === 'string' ? value : null;
  return typeof value === 'number' ? value : null;
}

/** The answer in an attempt file; null when it has none (claimed, not answered), or is of another server. */
function answerIn(check: UpdateCheck, slot: number, env: NodeJS.ProcessEnv): CheckAnswer | null {
  try {
    const parsed = JSON.parse(readFileSync(attemptFile(check, slot, env), 'utf8')) as unknown;
    if (!isObject(parsed) || typeof parsed.answeredAt !== 'number') return null;
    if (check.kind === 'server' && parsed.origin !== check.origin) return null;
    return { slot, answeredAt: parsed.answeredAt, value: valueOf(check, parsed.value) };
  } catch {
    return null;
  }
}

/** The answer of the latest answered attempt at `now` (later slots ignored); null when none was answered. */
export function latestAnswer(
  check: UpdateCheck,
  now: number,
  env: NodeJS.ProcessEnv = process.env,
): CheckAnswer | null {
  for (const slot of attemptSlots(check, env).filter((other) => plausible(other, now))) {
    const answer = answerIn(check, slot, env);
    if (answer) return answer;
  }
  return null;
}

/** The value of an answer when it is recent enough to be shown; null otherwise. */
export function shownValue(answer: CheckAnswer | null, now: number): CheckValue {
  if (answer === null || !isWithin(answer.answeredAt, now, MAX_ANSWER_AGE_MS)) return null;
  return answer.value;
}

const originPart = (check: UpdateCheck) => (check.kind === 'server' ? { origin: check.origin } : {});

/** Removes the attempt files from a wrong clock (too far ahead), and the oldest beyond KEPT_ATTEMPTS. */
function removeOldAttempts(check: UpdateCheck, now: number, env: NodeJS.ProcessEnv): void {
  const slots = attemptSlots(check, env);
  const future = slots.filter((slot) => !plausible(slot, now));
  const old = slots.filter((slot) => plausible(slot, now)).slice(KEPT_ATTEMPTS);
  for (const slot of [...future, ...old]) {
    try {
      unlinkSync(attemptFile(check, slot, env));
    } catch {
      // Removed by another process.
    }
  }
}

/**
 * Claims the attempt of a check for the day slot of `now()` (read here, as the claim is made): its slot when this
 * process created its file, null when it is already claimed (also for a later slot) or cannot be.
 */
export function claimCheck(
  check: UpdateCheck,
  now: () => number,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const at = now();
  const slot = slotOf(at);
  const latest = attemptSlots(check, env).find((other) => plausible(other, at)) ?? -1;
  if (latest >= slot) return null;
  const file = attemptFile(check, slot, env);
  const claim = `${JSON.stringify({ ...originPart(check), slot, claimedAt: at })}\n`;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    // `wx`: created by this process only; another one that claims the same slot fails here.
    writeFileSync(file, claim, { flag: 'wx', mode: 0o600 });
  } catch {
    return null;
  }
  removeOldAttempts(check, at, env);
  return slot;
}

/**
 * The answer of the attempt of `slot`, written into its own file by the one worker launched for it (whole, through
 * a rename). A failed attempt (`answer` null) writes nothing: the earlier answers stay.
 */
export function recordOutcome(
  check: UpdateCheck,
  slot: number,
  answer: { value: CheckValue } | null,
  now: number,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (answer === null) return;
  const file = attemptFile(check, slot, env);
  const temp = `${file}.${process.pid}.tmp`;
  const content = { ...originPart(check), slot, answeredAt: now, value: answer.value };
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(temp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } catch {
    // A read-only settings folder: the answer is lost.
  }
}

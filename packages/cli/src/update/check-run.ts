// One update check, as the background process (check-worker.ts) makes it: ask npm for the latest version, or a
// server for its core API version (`GET /api/version`, no sign-in), and keep the answer in the file of the attempt
// (its day slot) that launched it. A failed check writes nothing: the earlier answer stays (check-cache.ts).
// No credential is sent: only the address and an Accept header (http-get.ts).
import { type CheckValue, type UpdateCheck, recordOutcome } from './check-cache.js';
import type { GetText } from './http-get.js';
import { latestOf, npmLatestBody } from './npm-latest.js';

export type { UpdateCheck } from './check-cache.js';

/** A check and the day slot of the attempt it answers. */
export interface CheckAttempt {
  check: UpdateCheck;
  slot: number;
}

/** A check waits no longer than this for its answer. */
export const CHECK_TIMEOUT_MS = 1500;

export interface CheckRunDeps {
  get: GetText;
  now: () => number;
  env: NodeJS.ProcessEnv;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The `api` of a `GET /api/version` answer; null when it has none. */
export function apiOf(body: string | null): number | null {
  if (body === null) return null;
  try {
    const { api } = JSON.parse(body) as { api?: unknown };
    return typeof api === 'number' && Number.isInteger(api) ? api : null;
  } catch {
    return null;
  }
}

/** Whether `GET /api/version` was answered by a Foliwake server: it also names its engine and its contract. */
export function isVersionAnswer(body: string | null): boolean {
  if (body === null || apiOf(body) === null) return false;
  const { engine, contract } = JSON.parse(body) as { engine?: unknown; contract?: unknown };
  return typeof engine === 'string' && typeof contract === 'string';
}

/** A server's answer: its api (null when it names none), or null when the body is no JSON object at all. */
function serverAnswer(body: string | null): { value: CheckValue } | null {
  if (body === null) return null;
  try {
    return isObject(JSON.parse(body)) ? { value: apiOf(body) } : null;
  } catch {
    return null;
  }
}

/** npm's answer: its latest version, or null when the registry did not name one (a failed check). */
function npmAnswer(body: string | null): { value: CheckValue } | null {
  const latest = latestOf(body);
  return latest === null ? null : { value: latest };
}

async function answerOf(check: UpdateCheck, get: GetText): Promise<{ value: CheckValue } | null> {
  if (check.kind === 'npm') return npmAnswer(await npmLatestBody(get, CHECK_TIMEOUT_MS));
  const options = { timeoutMs: CHECK_TIMEOUT_MS, accept: 'application/json' };
  return serverAnswer(await get(`${check.origin}/api/version`, options));
}

export async function runCheck({ check, slot }: CheckAttempt, { get, now, env }: CheckRunDeps): Promise<void> {
  recordOutcome(check, slot, await answerOf(check, get), now(), env);
}

/** The arguments of check-worker.ts for an attempt (`npm <slot>`, `server <slot> <origin>`), and back. */
export function checkArgs({ check, slot }: CheckAttempt): string[] {
  return check.kind === 'npm' ? ['npm', String(slot)] : ['server', String(slot), check.origin];
}

export function checkOfArgs([kind, slotText, origin]: readonly string[]): CheckAttempt | null {
  const slot = Number(slotText);
  if (!Number.isSafeInteger(slot) || slot < 0) return null;
  if (kind === 'npm') return { check: { kind: 'npm' }, slot };
  if (kind === 'server' && origin) return { check: { kind: 'server', origin }, slot };
  return null;
}

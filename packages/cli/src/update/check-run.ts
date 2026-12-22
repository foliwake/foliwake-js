// One update check, as the background process (check-worker.ts) makes it: ask npm for the latest version, or a
// server for its core API version (`GET /api/version`, no sign-in), and keep the answer in the check's file.
// A failed check keeps the earlier answer and its time (check-cache.ts says how long it is shown).
// No credential is sent: only the address and an Accept header (http-get.ts).
import { type CheckValue, type UpdateCheck, recordOutcome } from './check-cache.js';
import type { GetText } from './http-get.js';
import { latestOf, npmLatestBody } from './npm-latest.js';

export type { UpdateCheck } from './check-cache.js';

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

async function checkNpm({ get, now, env }: CheckRunDeps): Promise<void> {
  const body = await npmLatestBody(get, CHECK_TIMEOUT_MS);
  recordOutcome({ kind: 'npm' }, npmAnswer(body), now(), env);
}

async function checkServer(origin: string, { get, now, env }: CheckRunDeps): Promise<void> {
  const body = await get(`${origin}/api/version`, { timeoutMs: CHECK_TIMEOUT_MS, accept: 'application/json' });
  recordOutcome({ kind: 'server', origin }, serverAnswer(body), now(), env);
}

export function runCheck(check: UpdateCheck, deps: CheckRunDeps): Promise<void> {
  return check.kind === 'npm' ? checkNpm(deps) : checkServer(check.origin, deps);
}

/** The arguments of check-worker.ts for a check, and back. */
export const checkArgs = (check: UpdateCheck): string[] => (check.kind === 'npm' ? ['npm'] : ['server', check.origin]);

export function checkOfArgs([kind, origin]: readonly string[]): UpdateCheck | null {
  if (kind === 'npm') return { kind: 'npm' };
  if (kind === 'server' && origin) return { kind: 'server', origin };
  return null;
}

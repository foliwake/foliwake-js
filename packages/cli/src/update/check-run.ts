// One update check, as the background process (check-worker.ts) makes it: ask npm for the latest version, or a
// server for its core API version (`GET /api/version`, no sign-in), and keep the answer in update-check.json.
// No answer keeps what was known before. Nothing about this computer or its user is sent.
import { updateCheckCache } from './check-cache.js';
import type { GetText } from './http-get.js';
import { npmLatest } from './npm-latest.js';

/** A check waits no longer than this for its answer. */
export const CHECK_TIMEOUT_MS = 1500;

export type UpdateCheck = { kind: 'npm' } | { kind: 'server'; origin: string };

export interface CheckRunDeps {
  get: GetText;
  now: () => number;
  env: NodeJS.ProcessEnv;
}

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

async function checkNpm({ get, now, env }: CheckRunDeps): Promise<void> {
  const latest = await npmLatest(get, CHECK_TIMEOUT_MS);
  updateCheckCache((cache) => {
    cache.npm = { checkedAt: now(), latest: latest ?? cache.npm?.latest ?? null };
  }, env);
}

async function checkServer(origin: string, { get, now, env }: CheckRunDeps): Promise<void> {
  const body = await get(`${origin}/api/version`, { timeoutMs: CHECK_TIMEOUT_MS, accept: 'application/json' });
  const api = apiOf(body);
  updateCheckCache((cache) => {
    cache.servers[origin] = { checkedAt: now(), api: api ?? cache.servers[origin]?.api ?? null };
  }, env);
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

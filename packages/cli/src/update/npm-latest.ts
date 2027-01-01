// The latest version of @foliwake/cli on npm: its `latest` dist-tag, read from the registry's dist-tags
// endpoint (a few bytes; the request carries only the address and an Accept header).
import type { GetText } from './http-get.js';
import { parseVersion } from './semver.js';

export const PACKAGE_NAME = '@foliwake/cli';

export const DIST_TAGS_URL = 'https://registry.npmjs.org/-/package/@foliwake%2Fcli/dist-tags';

/** `latest` of a dist-tags answer when it is a version; null otherwise. */
export function latestOf(body: string | null): string | null {
  if (body === null) return null;
  try {
    const { latest } = JSON.parse(body) as { latest?: unknown };
    return typeof latest === 'string' && parseVersion(latest) ? latest : null;
  } catch {
    return null;
  }
}

/** The registry's dist-tags answer, or null when it cannot be read in time. */
export const npmLatestBody = (get: GetText, timeoutMs: number): Promise<string | null> =>
  get(DIST_TAGS_URL, { timeoutMs, accept: 'application/json' });

/** The latest version on npm, or null when the registry cannot be read in time. */
export async function npmLatest(get: GetText, timeoutMs: number): Promise<string | null> {
  return latestOf(await npmLatestBody(get, timeoutMs));
}

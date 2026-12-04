// The asset prefix of site.yaml `delivery`: the path code and media URLs of live pages are under.
// The same rule as the engine's (delivery-paths.ts there), so a site checked here passes there.
import { RESERVED_PREFIXES } from './constants.js';

/** The longest asset prefix `site.yaml` may set (`delivery.assetPrefix`). */
export const ASSET_PREFIX_MAX_LENGTH = 100;

// One segment of a page path, and one that no page path has: it starts with `_`.
const PAGE_SEGMENT = '[a-z0-9]+(?:[-_][a-z0-9]+)*';
const MARKER_SEGMENT = `_${PAGE_SEGMENT}`;

// An asset prefix: page-like segments, then one marker segment. No page can live under it.
const ASSET_PREFIX = new RegExp(`^(?:/${PAGE_SEGMENT})*/${MARKER_SEGMENT}$`);

function firstSegmentIsReserved(path: string): boolean {
  return RESERVED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Why `value` is not an allowed asset prefix (null: it is). A prefix is a path such as `/news/_fw`:
 * lower-case page-like segments, the last one starting with `_` (no page path has such a segment, so
 * an asset URL under the prefix can never be a page).
 */
export function assetPrefixProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be a path such as /news/_fw';
  if (value.length > ASSET_PREFIX_MAX_LENGTH) return `is longer than ${ASSET_PREFIX_MAX_LENGTH} characters`;
  if (!ASSET_PREFIX.test(value)) {
    return 'must be a path of lower-case segments whose last segment starts with _, such as /news/_fw';
  }
  if (firstSegmentIsReserved(value)) return 'must not start with a reserved prefix (/code, /media, …)';
  return null;
}

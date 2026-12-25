// The settings for slices of large indexed files behind the instance's own Varnish, in two steps: a storage in Varnish
// for slices alone (`docker configure --cache-slices`), then the offer to readers (`--offer-slices`).
//
// A Varnish with that storage and a Varnish without it never read the same file of rules. The one with it would put
// pages among the slices under rules that do not name it; the one without it refuses rules that do. Each has a file of
// its own in the shared volume and waits until it is there, so neither starts with the rules of the other. What an
// earlier activation left is removed first (slice-rules.ts), so the wait ends with what this server wrote.
import { DockerUsageError } from './context.js';
import type { EnvValues } from './env-keys.js';

/** What the storage is called in Varnish and in the server's rules. */
export const SLICE_STORAGE = 'slices';
/** The one size of slices the engine knows. */
const SLICE_WORD = '16k';

/** Where the server's container sees the volume it shares with Varnish. */
export const RULES_DIR = '/varnish';
export const PAGE_RULES = 'default.vcl';
export const SLICE_RULES = 'slices.vcl';

const SIZE = /^[1-9]\d{0,5}[MG]$/;

/** The size typed for `--cache-slices`, as Varnish reads it; null for `none`. */
export function sliceSizeOf(typed: string): string | null {
  if (typed === 'none') return null;
  const size = typed.toUpperCase();
  if (SIZE.test(size)) return size;
  throw new DockerUsageError(
    `--cache-slices must be a size such as 256M or 1G, or none; got ${JSON.stringify(typed)}.`,
  );
}

/** The size of the storage for slices in these settings, or null when Varnish has none. */
export const sliceStorageOf = (values: EnvValues): string | null => values.VARNISH_SLICES_SIZE || null;

/** Whether these settings tell readers that slices exist. */
export const offersSlices = (values: EnvValues): boolean => Boolean(values.FOLIWAKE_SLICES);

/** Where the server writes the rules of the Varnish that these settings describe. */
export const rulesFileOf = (values: EnvValues): string =>
  `${RULES_DIR}/${sliceStorageOf(values) === null ? PAGE_RULES : SLICE_RULES}`;

/** The storage for slices of the instance's Varnish: of `size`, or none. The offer never outlives the storage. */
export function setSliceStorage(values: EnvValues, size: string | null): void {
  if (size === null) {
    delete values.VARNISH_SLICES_SIZE;
    delete values.FOLIWAKE_CACHE_SLICE_STORAGE;
    delete values.FOLIWAKE_SLICES;
  } else {
    values.VARNISH_SLICES_SIZE = size;
    values.FOLIWAKE_CACHE_SLICE_STORAGE = SLICE_STORAGE;
  }
  if (values.FOLIWAKE_CACHE_VCL_OUTPUT) values.FOLIWAKE_CACHE_VCL_OUTPUT = rulesFileOf(values);
}

export function setSliceOffer(values: EnvValues, offered: boolean): void {
  if (offered) values.FOLIWAKE_SLICES = SLICE_WORD;
  else delete values.FOLIWAKE_SLICES;
}

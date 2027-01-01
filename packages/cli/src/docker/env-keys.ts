// The .env keys `foliwake docker` owns: written in its block of an instance's .env (env-block.ts).
/** The keys of the block; the operator's own lines go outside it and are kept. */
export const ENV_KEYS = [
  'FOLIWAKE_INSTANCE',
  'FOLIWAKE_TRACES',
  'FOLIWAKE_IMAGE',
  'FOLIWAKE_BIND',
  'FOLIWAKE_HOST_PORT',
  'FOLIWAKE_PUBLIC_ORIGIN',
  'FOLIWAKE_DOMAIN',
  'FOLIWAKE_TRUST_PROXY',
  'FOLIWAKE_OWNER_EMAIL',
  'FOLIWAKE_STORAGE_ENDPOINT',
  'FOLIWAKE_STORAGE_REGION',
  'FOLIWAKE_STORAGE_BUCKET',
  'FOLIWAKE_STORAGE_CREATE_BUCKETS',
  'FOLIWAKE_STORAGE_ACCESS_KEY_ID',
  'FOLIWAKE_STORAGE_SECRET_ACCESS_KEY',
  'OTEL_EXPORTER_OTLP_ENDPOINT',
  'OTEL_EXPORTER_OTLP_HEADERS',
  'FOLIWAKE_ENVIRONMENT',
  'FOLIWAKE_TRACE_URL_TEMPLATE',
  'JAEGER_CONFIG',
  'JAEGER_UI_PORT',
  // `--cache varnish` (cache-plan.ts): the mode, the server's cache settings, the Varnish port.
  'FOLIWAKE_CACHE',
  'FOLIWAKE_CACHE_VCL_OUTPUT',
  'FOLIWAKE_CACHE_URL',
  'FOLIWAKE_CACHE_BACKEND',
  'VARNISH_PORT',
  // `--cache-slices` and `--offer-slices` (slices.ts): Varnish's storage for slices, and the offer to readers.
  'VARNISH_SLICES_SIZE',
  'FOLIWAKE_CACHE_SLICE_STORAGE',
  'FOLIWAKE_SLICES',
  // Not read by Compose: the image before the last `update`, for the rollback hint of `status`.
  'FOLIWAKE_PREVIOUS_IMAGE',
] as const;

export type EnvKey = (typeof ENV_KEYS)[number];
export type EnvValues = Partial<Record<EnvKey, string>>;

const SLICE_KEYS: readonly string[] = ['VARNISH_SLICES_SIZE', 'FOLIWAKE_CACHE_SLICE_STORAGE', 'FOLIWAKE_SLICES'];

/** Keys that an operator may have set by hand before the CLI knew them. */
export const isSliceKey = (key: string): boolean => SLICE_KEYS.includes(key);

/** Whether the CLI decides about `key` in these settings: about those of slices once `--cache-slices` was used. */
export function isManaged(key: string, values: EnvValues): key is EnvKey {
  if (!(ENV_KEYS as readonly string[]).includes(key)) return false;
  return !isSliceKey(key) || SLICE_KEYS.some((each) => each in values);
}

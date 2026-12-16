// The storage flags of `docker configure`: where the server keeps the sites created from now on. A site that exists
// stays where it is. Those that were created with the storage of the instance read its key from the same two variables,
// so a new key is theirs too (src/server/one-port/first-start.ts of the engine).
// The key is never a flag: it comes from this command's environment or from a hidden question, as in `install`.
import { askerOf } from './asker.js';
import { type DockerContext, DockerUsageError } from './context.js';
import type { EnvValues } from './env-keys.js';
import { checkStorageAddress } from './storage-rules.js';

export interface StorageRequest {
  storageEndpoint?: string;
  storageRegion?: string;
  storageBucket?: string;
  storageCreateBuckets?: boolean;
}

interface StorageKey {
  id: string;
  secret: string;
}

const changesStorage = (request: StorageRequest): boolean =>
  [request.storageEndpoint, request.storageRegion, request.storageBucket, request.storageCreateBuckets].some(
    (value) => value !== undefined,
  );

/** The address as it will be: what is given, else what the instance has, else the defaults of `install`. */
function addressOf(values: EnvValues, request: StorageRequest) {
  const endpoint = request.storageEndpoint ?? (values.FOLIWAKE_STORAGE_ENDPOINT || undefined);
  if (endpoint === undefined) {
    throw new DockerUsageError(
      'This instance has no S3 storage in its settings: name it with --storage-endpoint. Nothing was changed.',
    );
  }
  return {
    endpoint,
    region: request.storageRegion ?? (values.FOLIWAKE_STORAGE_REGION || 'us-east-1'),
    bucket: request.storageBucket ?? (values.FOLIWAKE_STORAGE_BUCKET || 'foliwake-{org}-{site}'),
  };
}

/** A key with both of its parts, null without either; half a key is refused. */
function wholeKey(source: NodeJS.ProcessEnv | EnvValues, where: string): StorageKey | null {
  const id = source.FOLIWAKE_STORAGE_ACCESS_KEY_ID?.trim();
  const secret = source.FOLIWAKE_STORAGE_SECRET_ACCESS_KEY?.trim();
  if (!id && !secret) return null;
  if (id && secret) return { id, secret };
  throw new DockerUsageError(
    `Only one part of the S3 key is set in ${where}: set both FOLIWAKE_STORAGE_ACCESS_KEY_ID and ` +
      'FOLIWAKE_STORAGE_SECRET_ACCESS_KEY in the environment of this command. Nothing was changed.',
  );
}

const keyIn = (values: EnvValues): StorageKey | null => wholeKey(values, 'the settings of the instance');

/** The key given with this command, else the one the instance has, else the answers in a terminal. */
async function keyOf(ctx: DockerContext, values: EnvValues): Promise<StorageKey> {
  const given = wholeKey(ctx.env, 'the environment');
  if (given) {
    ctx.err('The S3 key is taken from the environment of this command.');
    return given;
  }
  const kept = keyIn(values);
  if (kept) return kept;
  if (!ctx.interactive) {
    throw new DockerUsageError(
      'The S3 key is read from FOLIWAKE_STORAGE_ACCESS_KEY_ID and FOLIWAKE_STORAGE_SECRET_ACCESS_KEY in ' +
        'the environment of this command (never from a flag); set both. Nothing was changed.',
    );
  }
  const id = await askerOf(ctx).secret('Access key id');
  const secret = await askerOf(ctx).secret('Secret access key');
  return { id, secret };
}

function createsBuckets(values: EnvValues, { storageCreateBuckets }: StorageRequest): string {
  if (storageCreateBuckets !== undefined) return storageCreateBuckets ? '1' : '0';
  return values.FOLIWAKE_STORAGE_CREATE_BUCKETS || '1';
}

/** Said before the server starts with the new key: it may shut existing sites out of their buckets. */
function warnOfNewKey(ctx: DockerContext, before: StorageKey | null, key: StorageKey): void {
  if (before === null || (before.id === key.id && before.secret === key.secret)) return;
  ctx.err(
    'This replaces the S3 key of the instance. Existing sites that use this key read their buckets with the new one ' +
      'from now on: it must open those buckets too, or the sites stop answering.',
  );
}

/** Writes the storage settings into the values; refuses, before anything changes, what the engine would refuse. */
export async function configureStorage(ctx: DockerContext, values: EnvValues, request: StorageRequest): Promise<void> {
  if (!changesStorage(request)) return;
  const address = addressOf(values, request);
  checkStorageAddress(address);
  const before = keyIn(values);
  const key = await keyOf(ctx, values);
  warnOfNewKey(ctx, before, key);
  values.FOLIWAKE_STORAGE_ENDPOINT = address.endpoint;
  values.FOLIWAKE_STORAGE_REGION = address.region;
  values.FOLIWAKE_STORAGE_BUCKET = address.bucket;
  values.FOLIWAKE_STORAGE_CREATE_BUCKETS = createsBuckets(values, request);
  values.FOLIWAKE_STORAGE_ACCESS_KEY_ID = key.id;
  values.FOLIWAKE_STORAGE_SECRET_ACCESS_KEY = key.secret;
}

/** What the new settings mean for the sites, once the server runs with them. */
export function reportStorage(ctx: DockerContext, values: EnvValues, request: StorageRequest): void {
  if (!changesStorage(request)) return;
  ctx.out(
    `Sites created from now on are kept at ${values.FOLIWAKE_STORAGE_ENDPOINT}. Existing sites stay where they are.`,
  );
}

// Slices of large indexed files behind the instance's own Varnish, in two steps of `docker configure`: a storage in
// Varnish for slices alone (`--cache-slices`), then the offer to readers (`--offer-slices`).
//
// That pages and slices never share a storage is not decided here but where Varnish starts (compose.varnish.yaml): it
// has the second storage exactly while the rules it runs name it, and stores no slice under others, whatever the
// settings, the image and an interrupted command left. So an offer does no harm to a Varnish without that storage: it
// passes slices on.
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import type { EnvValues } from './env-keys.js';
import { type Instance, containerOf, findInstance } from './instance.js';
import { COMMAND } from '../settings.js';

export interface SliceRequest {
  /** The size of the storage for slices, such as `256M`, or `none`. */
  cacheSlices?: string;
  /** Whether readers are told that slices exist. */
  offerSlices?: boolean;
}

/** The name of the storage in the server's rules; compose.varnish.yaml looks for it there. */
const STORAGE = 'slices';
/** The one size of a slice that the engine knows. */
const SLICE_SIZE = '16k';

const SIZE = /^[1-9]\d{0,5}[MG]$/;
/** Varnish looks for new rules every 5 seconds, and the server may write them after it is healthy. */
const SEEN_WITHIN_MS = 30_000;
const ASK_EVERY_MS = 1000;

const configure = (name: string, flags: string): string => `\`${COMMAND} docker configure ${name} ${flags}\``;

/** Compose gives a container another name than usual after a start that was interrupted. */
function logsOf(instance: Instance): string {
  const cache = containerOf(instance, 'cache');
  return cache ? ` \`docker logs ${cache.name}\` says what Varnish does.` : '';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Takes the storage away, and the offer, which never outlives it. */
export function removeSlices(values: EnvValues): void {
  delete values.VARNISH_SLICES_SIZE;
  delete values.FOLIWAKE_CACHE_SLICE_STORAGE;
  delete values.FOLIWAKE_SLICES;
}

function addStorage(name: string, values: EnvValues, typed: string): void {
  const size = typed.toUpperCase();
  if (!SIZE.test(size)) {
    throw new DockerUsageError(
      `--cache-slices must be a size such as 256M or 1G, or none; got ${JSON.stringify(typed)}.`,
    );
  }
  if (values.FOLIWAKE_CACHE !== 'varnish') {
    throw new DockerUsageError(`${name} has no Varnish for --cache-slices: add --cache varnish to the same command.`);
  }
  values.VARNISH_SLICES_SIZE = size;
  values.FOLIWAKE_CACHE_SLICE_STORAGE = STORAGE;
}

/** Writes the request into the values, after the cache of the instance was settled there. */
export function applySlices(name: string, values: EnvValues, { cacheSlices, offerSlices }: SliceRequest): void {
  if (cacheSlices === 'none') removeSlices(values);
  else if (cacheSlices !== undefined) addStorage(name, values, cacheSlices);
  if (offerSlices === undefined) return;
  delete values.FOLIWAKE_SLICES;
  if (!offerSlices) return;
  if (!values.VARNISH_SLICES_SIZE) {
    throw new DockerUsageError(
      `${name} has no memory for slices in Varnish. First run ${configure(name, '--cache-slices 256M')}.`,
    );
  }
  values.FOLIWAKE_SLICES = SLICE_SIZE;
}

/** Whether the instance's Varnish has the storage for slices now. */
async function hasStorage(ctx: DockerContext, instance: Instance): Promise<'yes' | 'no' | 'not known'> {
  const cache = containerOf(instance, 'cache');
  if (!cache) return 'no';
  const listed = await ctx.docker.run(['exec', cache.id, 'varnishadm', 'storage.list']);
  if (listed.code !== 0) return 'not known';
  return new RegExp(`\\bstorage\\.${STORAGE}\\b`).test(listed.stdout) ? 'yes' : 'no';
}

/** Before anything changes: an offer is made only when Varnish was seen with the storage. */
export async function checkOffer(ctx: DockerContext, instance: Instance, values: EnvValues): Promise<void> {
  if ((await hasStorage(ctx, instance)) === 'yes') return;
  const { name } = instance;
  throw new DockerUsageError(
    `Varnish of ${name} was not seen to have memory for slices. Nothing was changed. First run ` +
      `${configure(name, `--cache-slices ${values.VARNISH_SLICES_SIZE}`)}.${logsOf(instance)}`,
  );
}

/** After the new containers run: waits until Varnish has the storage, and tells the next step. */
export async function finishSlices(
  ctx: DockerContext,
  name: string,
  { cacheSlices, offerSlices }: SliceRequest,
  withinMs = SEEN_WITHIN_MS,
): Promise<void> {
  if (offerSlices) ctx.out('The server is set to offer slices to the readers of every site.');
  if (cacheSlices === undefined || cacheSlices === 'none') return;
  const instance = await findInstance(ctx, name);
  const deadline = Date.now() + withinMs;
  while ((await hasStorage(ctx, instance)) !== 'yes') {
    if (Date.now() >= deadline) throw new DockerFailure(notSeen(instance));
    await sleep(Math.min(ASK_EVERY_MS, withinMs));
  }
  ctx.out('Varnish has memory for slices of large indexed files.');
  const isOffered = containerOf(instance, 'server')?.env.offersSlices;
  if (!isOffered) ctx.out(`Readers are not told yet. Next: ${configure(name, '--offer-slices')}.`);
}

const notSeen = (instance: Instance): string =>
  `${instance.name} runs with the new settings, but its Varnish was not seen to have memory for slices. Run the same ` +
  `command again. If it says the same: an engine image from before 17 December 2026 does not know them.` +
  `${logsOf(instance)} ${configure(instance.name, '--cache-slices none')} goes back.`;

/** The line of `docker status`: what is set, and what Varnish has; null when there is nothing of either. */
export async function slicesText(ctx: DockerContext, instance: Instance): Promise<string | null> {
  const { slicesSize, offersSlices } = containerOf(instance, 'server')?.env ?? {};
  const storage = await hasStorage(ctx, instance);
  // Switched off, Varnish can still have the storage: the server may not have written its new rules.
  if (!slicesSize && !offersSlices && storage !== 'yes') return null;
  const set = `set: ${slicesSize ?? 'no'} memory, ${offersSlices ? 'offer' : 'no offer'}`;
  return `${set}; Varnish has memory for them now: ${storage}`;
}

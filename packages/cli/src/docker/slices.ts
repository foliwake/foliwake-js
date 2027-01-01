// Slices of large indexed files behind the instance's own Varnish, in two steps of `docker configure`: a storage in
// Varnish for slices alone (`--cache-slices`), then the offer to readers (`--offer-slices`).
//
// That pages and slices never share a storage is not decided here but where Varnish starts (compose.varnish.yaml): it
// has the second storage exactly while the rules that the server writes name it, whatever the settings, the image and
// an interrupted command left. So to see that storage is to know that the rules keep slices apart.
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import type { EnvValues } from './env-keys.js';
import { type Instance, containerOf, findInstance } from './instance.js';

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

const configure = (name: string, flags: string): string => `\`foliwake docker configure ${name} ${flags}\``;

/** Compose gives a container another name than usual after a start that was interrupted. */
const logsOf = (instance: Instance): string => `\`docker logs ${containerOf(instance, 'cache')?.name}\``;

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

/** Whether the instance's Varnish keeps slices in a storage of their own now. */
async function keepsSlices(ctx: DockerContext, instance: Instance): Promise<boolean> {
  const cache = containerOf(instance, 'cache');
  if (cache?.state !== 'running') return false;
  const listed = await ctx.docker.run(['exec', cache.id, 'varnishadm', 'storage.list']);
  return listed.code === 0 && new RegExp(`\\bstorage\\.${STORAGE}\\b`).test(listed.stdout);
}

/** Before anything changes: readers are told of slices only when Varnish keeps them apart already. */
export async function checkOffer(ctx: DockerContext, instance: Instance, values: EnvValues): Promise<void> {
  if (await keepsSlices(ctx, instance)) return;
  const { name } = instance;
  throw new DockerUsageError(
    `The Varnish of ${name} does not keep slices apart from pages yet. Nothing was changed. First run ` +
      `${configure(name, `--cache-slices ${values.VARNISH_SLICES_SIZE}`)}; ${logsOf(instance)} says what Varnish does.`,
  );
}

/** After the new containers run: waits until Varnish has the storage, and tells the next step. */
export async function finishSlices(
  ctx: DockerContext,
  name: string,
  { cacheSlices, offerSlices }: SliceRequest,
  withinMs = SEEN_WITHIN_MS,
): Promise<void> {
  if (offerSlices) ctx.out('Slices are offered to the readers of every site of this server.');
  if (cacheSlices === undefined || cacheSlices === 'none') return;
  const instance = await findInstance(ctx, name);
  const deadline = Date.now() + withinMs;
  while (!(await keepsSlices(ctx, instance))) {
    if (Date.now() >= deadline) throw new DockerFailure(notSeen(instance));
    await sleep(Math.min(ASK_EVERY_MS, withinMs));
  }
  ctx.out('Varnish keeps slices of large indexed files in memory of their own.');
  const isOffered = containerOf(instance, 'server')?.env.offersSlices;
  if (!isOffered) ctx.out(`Readers are not told yet. Next: ${configure(name, '--offer-slices')}.`);
}

const notSeen = (instance: Instance): string =>
  `${instance.name} runs with the new settings, but its Varnish has no memory for slices yet. Run the same command ` +
  `again. If it says the same: an engine image from before 16 December 2026 does not know slices, and ` +
  `${logsOf(instance)} says what Varnish does. ${configure(instance.name, '--cache-slices none')} goes back.`;

/** The line of `docker status`; null when the instance has no memory for slices. */
export async function slicesText(ctx: DockerContext, instance: Instance): Promise<string | null> {
  const { slicesSize, offersSlices } = containerOf(instance, 'server')?.env ?? {};
  if (!slicesSize) return null;
  const offer = offersSlices ? 'offered to readers' : 'not offered to readers';
  const state = (await keepsSlices(ctx, instance)) ? 'kept apart from pages' : 'Varnish does not keep them now';
  return `${slicesSize} of memory, ${offer}; ${state}`;
}

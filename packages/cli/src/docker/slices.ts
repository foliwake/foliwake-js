// Slices of large indexed files behind the instance's own Varnish, in two steps of `docker configure`: a storage in
// Varnish for slices alone (`--cache-slices`), then the offer to readers (`--offer-slices`).
//
// That pages and slices never share a storage is not decided here but where Varnish starts (compose.varnish.yaml): it
// has the second storage exactly while the rules it runs name it, and stores no slice under others. Here the offer
// follows: a server that may write other rules starts without it, and gets it back once Varnish was seen with the
// storage, under the rules of that server (update.ts).
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import type { EnvValues } from './env-keys.js';
import { type Instance, containerOf, findInstance } from './instance.js';

export interface SliceRequest {
  /** The size of the storage for slices, such as `256M`, or `none`. */
  cacheSlices?: string;
  /** Whether readers are told that slices exist. */
  offerSlices?: boolean;
}

/** Whether Varnish keeps slices in a storage of their own, under the rules the server wrote last. */
type Kept = 'yes' | 'no' | 'not known';

/** The name of the storage in the server's rules; compose.varnish.yaml looks for it there. */
const STORAGE = 'slices';
/** The one size of a slice that the engine knows. */
const SLICE_SIZE = '16k';

const SIZE = /^[1-9]\d{0,5}[MG]$/;
/** Varnish looks for new rules every 5 seconds, and compiles them. */
const SEEN_WITHIN_MS = 30_000;
const ASK_EVERY_MS = 1000;

/** Fails while Varnish does not run the file that the server wrote last. */
const LIST_STORAGES = 'cmp -s /etc/varnish/foliwake/default.vcl /var/lib/varnish/loaded && varnishadm storage.list';

const configure = (name: string, flags: string): string => `\`foliwake docker configure ${name} ${flags}\``;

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
  setOffer(values);
}

export const setOffer = (values: EnvValues): void => {
  values.FOLIWAKE_SLICES = SLICE_SIZE;
};

/** Takes the offer out of the values for a start after which Varnish must be seen first; whether it was there. */
export function withholdOffer(values: EnvValues): boolean {
  const isOffered = values.FOLIWAKE_SLICES !== undefined;
  delete values.FOLIWAKE_SLICES;
  return isOffered;
}

export async function slicesKept(ctx: DockerContext, instance: Instance): Promise<Kept> {
  const cache = containerOf(instance, 'cache');
  if (!cache) return 'no';
  if (cache.state !== 'running') return 'not known';
  const listed = await ctx.docker.run(['exec', cache.id, 'sh', '-c', LIST_STORAGES]);
  if (listed.code !== 0) return 'not known';
  return new RegExp(`\\bstorage\\.${STORAGE}\\b`).test(listed.stdout) ? 'yes' : 'no';
}

/** Waits until Varnish keeps slices apart. Null: it does; else why readers are not told, and what to do. */
export async function whyNotKept(ctx: DockerContext, name: string): Promise<string | null> {
  const withinMs = ctx.varnishWaitMs ?? SEEN_WITHIN_MS;
  const deadline = Date.now() + withinMs;
  for (;;) {
    const instance = await findInstance(ctx, name);
    const kept = await slicesKept(ctx, instance);
    if (kept === 'yes') return null;
    if (Date.now() >= deadline) return notKept(instance, kept);
    await sleep(Math.min(ASK_EVERY_MS, withinMs));
  }
}

function notKept(instance: Instance, kept: Kept): string {
  const { name } = instance;
  const what =
    kept === 'no'
      ? 'its Varnish has no memory for slices: an engine image from before 16 December 2026 does not know them'
      : 'its Varnish could not be asked, or does not run the rules that the server wrote last';
  // Compose gives a container another name than usual after a start that was interrupted.
  const cache = containerOf(instance, 'cache');
  const logs = cache ? ` \`docker logs ${cache.name}\` says what Varnish does.` : '';
  return (
    `${name} runs with the new settings, and readers are not told of slices: ${what}.${logs} When that is settled: ` +
    `${configure(name, '--offer-slices')}. To give the memory back: ${configure(name, '--cache-slices none')}.`
  );
}

/** After `--cache-slices <size>` without an offer: sees that Varnish has the storage, and tells the next step. */
export async function finishStorage(ctx: DockerContext, name: string, { cacheSlices }: SliceRequest): Promise<void> {
  if (cacheSlices === undefined || cacheSlices === 'none') return;
  const problem = await whyNotKept(ctx, name);
  if (problem !== null) throw new DockerFailure(problem);
  ctx.out('Varnish keeps slices of large indexed files in memory of their own.');
  ctx.out(`Readers are not told yet. Next: ${configure(name, '--offer-slices')}.`);
}

/** The line of `docker status`: what is set, and what Varnish was seen to do; null when nothing of it is set. */
export async function slicesText(ctx: DockerContext, instance: Instance): Promise<string | null> {
  const { slicesSize, offersSlices } = containerOf(instance, 'server')?.env ?? {};
  if (!slicesSize && !offersSlices) return null;
  const set = `set: ${slicesSize ?? 'no'} memory, ${offersSlices ? 'offer' : 'no offer'}`;
  return `${set}; kept apart from pages in Varnish: ${await slicesKept(ctx, instance)}`;
}

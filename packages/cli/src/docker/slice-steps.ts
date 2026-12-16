// Slices of large indexed files in `docker configure` and `docker update`: what may be changed together, what is
// refused before anything changes, and what the operator is told. The order itself is in slice-storage.ts (a file of
// rules for each kind of Varnish) and slice-rules.ts (nothing is offered before Varnish shows the mark of its rules).
import { cacheOf } from './cache-plan.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import type { EnvValues } from './env-keys.js';
import { type Instance, containerOf } from './instance.js';
import { imageKnowsSlices, removeOldSliceRules, sliceRulesProblem, waitForSliceRules } from './slice-rules.js';
import { composeArgs, composeEnv, isComposeOnDisk } from './settings-files.js';
import { offersSlices, setSliceOffer, setSliceStorage, sliceSizeOf, sliceStorageOf } from './slice-storage.js';

/** How long a Varnish that was just started may take to run the rules of a server that was just started. */
export const RULES_TIMEOUT_MS = 60_000;

export interface SliceRequest {
  /** The size of Varnish's storage for slices, such as `256M`, or `none`. */
  cacheSlices?: string;
  /** Whether readers are told that slices exist. */
  offerSlices?: boolean;
}

export interface SliceState {
  /** The size of Varnish's storage for slices, or null. */
  storage: string | null;
  offered: boolean;
}

/** What the settings say. */
export const slicesOf = (values: EnvValues): SliceState => ({
  storage: sliceStorageOf(values),
  offered: offersSlices(values),
});

/** What the containers were started with: after an interrupted command this differs from the settings. */
export const runningSlices = (instance: Instance): SliceState => ({
  storage: containerOf(instance, 'cache')?.env.sliceStorage ?? null,
  offered: Boolean(containerOf(instance, 'server')?.env.slices),
});

const isOn = ({ storage, offered }: SliceState): boolean => storage !== null || offered;

const configure = (name: string, flags: string): string => `\`foliwake docker configure ${name} ${flags}\``;

/** The offer rests on the Varnish and the engine that run now, so nothing that could start them anew goes with it. */
export function refuseOfferWithChange(name: string, request: SliceRequest): void {
  if (request.offerSlices !== true) return;
  const others = Object.entries(request).filter(([key, value]) => key !== 'offerSlices' && value !== undefined);
  if (others.length === 0) return;
  throw new DockerUsageError(
    '--offer-slices is a step of its own: it is made only after Varnish was seen to keep slices apart, and no other ' +
      `setting changes with it. Make the other changes first, then run ${configure(name, '--offer-slices')}.`,
  );
}

/** Writes the request into the values, after the cache of the instance was settled there. Nothing else is changed. */
export function applySlices(name: string, values: EnvValues, request: SliceRequest, before: SliceState): void {
  const size = request.cacheSlices === undefined ? undefined : sliceSizeOf(request.cacheSlices);
  const hasVarnish = cacheOf(values) === 'varnish';
  if (size && !hasVarnish) {
    throw new DockerUsageError(
      `--cache-slices needs a Varnish, and ${name} has none: add --cache varnish to the same command.`,
    );
  }
  if (size !== undefined) setSliceStorage(values, size);
  if (request.offerSlices !== undefined) setSliceOffer(values, request.offerSlices);
  const isNewToVarnish = hasVarnish && before.storage === null && before.offered;
  if (isNewToVarnish && offersSlices(values)) {
    throw new DockerUsageError(
      `${name} offers slices without a Varnish. A new Varnish must be seen to keep them apart first: add ` +
        `--no-offer-slices to this command, and offer them again afterwards.`,
    );
  }
}

/** The hash Compose gives the settings of Varnish on disk; null when it does not tell. */
async function varnishHashOnDisk(ctx: DockerContext, name: string): Promise<string | null> {
  const args = composeArgs(ctx.env, name, ['config', '--hash', 'varnish']);
  const asked = await ctx.docker.run(args, { env: composeEnv(ctx.env) });
  return asked.code === 0 ? (/^varnish ([0-9a-f]+)\s*$/.exec(asked.stdout)?.[1] ?? null) : null;
}

/**
 * The offer rests on the Varnish that runs. After an interrupted command, a line changed in .env or an update of this
 * CLI, the settings ask for another one, and Compose would start it together with the offer. `compose`: the file that
 * would be written.
 */
export async function refuseOfferForAnotherVarnish(
  ctx: DockerContext,
  instance: Instance,
  values: EnvValues,
  compose: string,
): Promise<void> {
  const storage = sliceStorageOf(values);
  const cache = containerOf(instance, 'cache');
  if (storage === null || cacheOf(values) === 'none') return;
  const { name } = instance;
  const isSame = await isComposeOnDisk(ctx.env, name, compose);
  if (isSame && cache && cache.configHash === (await varnishHashOnDisk(ctx, name))) return;
  throw new DockerUsageError(
    `--offer-slices is refused: the Varnish of ${name} was not started with the settings it has now. Nothing was ` +
      `changed. Finish that change first: ${configure(name, `--cache-slices ${storage}`)}.`,
  );
}

/** Before anything changes: what was asked for can work with this image, and an offer with the Varnish that runs. */
async function checkRequest(ctx: DockerContext, name: string, values: EnvValues, request: SliceRequest) {
  if (!(await imageKnowsSlices(ctx, values.FOLIWAKE_IMAGE as string))) {
    throw new DockerUsageError(
      `The engine image of ${name} (${values.FOLIWAKE_IMAGE}) is too old for slices of large files. ` +
        `Nothing was changed. Switch to a newer one first with \`foliwake docker update ${name}\`.`,
    );
  }
  if (request.offerSlices !== true || cacheOf(values) === 'none') return;
  if (sliceStorageOf(values) === null) {
    throw new DockerUsageError(
      `The Varnish of ${name} has no storage for slices, so they would push pages out. Nothing was changed. ` +
        `First run ${configure(name, '--cache-slices 256M')}.`,
    );
  }
  const problem = await sliceRulesProblem(ctx, name);
  if (problem !== null) {
    throw new DockerUsageError(`--offer-slices is refused: ${problem}. Nothing was changed. ${whereToLook(name)}`);
  }
}

const whereToLook = (name: string): string =>
  `\`docker logs ${name}-varnish-1\` and \`foliwake docker logs ${name}\` say why.`;

/**
 * An engine that does not know slices would write rules without them for a Varnish that has their storage, and pages
 * would fill it. So the storage and the offer go together with the engine that knew them. Only the values change here;
 * the result is what to tell the operator once the instance runs with them, or null when nothing had to go. `id`: the
 * image itself, when its name may stand for another one.
 */
export async function dropSlicesFor(
  ctx: DockerContext,
  name: string,
  values: EnvValues,
  image: string,
  id = image,
): Promise<string | null> {
  const { storage, offered } = slicesOf(values);
  if (!isOn({ storage, offered })) return null;
  if (await imageKnowsSlices(ctx, id)) return null;
  setSliceStorage(values, null);
  const again = [storage === null ? null : `--cache-slices ${storage}`, offered ? '--offer-slices' : null];
  const commands = again.filter((flags) => flags !== null).map((flags) => configure(name, flags));
  return (
    `${image} is too old for slices of large files: they were switched off with it, and readers use ranges. ` +
    `After an update to a newer image: ${commands.join(', then ')}.`
  );
}

/** `configure`: refuses what cannot work; takes slices away when another setting brings an image without them. */
export async function settleSlices(
  ctx: DockerContext,
  name: string,
  values: EnvValues,
  request: SliceRequest,
): Promise<string | null> {
  if (!isOn(slicesOf(values))) return null;
  const isAsked = request.offerSlices === true || (request.cacheSlices ?? 'none') !== 'none';
  if (!isAsked) return dropSlicesFor(ctx, name, values, values.FOLIWAKE_IMAGE as string);
  await checkRequest(ctx, name, values, request);
  return null;
}

/**
 * Right before the containers change. A Varnish with other storages is a new one, with an empty cache: the live sites
 * wait for it, and the first with a storage for slices must find no rules but those the server writes for it.
 */
export async function prepareVarnish(ctx: DockerContext, instance: Instance, values: EnvValues): Promise<void> {
  if (cacheOf(values) === 'none') return;
  const storage = sliceStorageOf(values);
  if (storage !== null) await removeOldSliceRules(ctx, instance, values.FOLIWAKE_IMAGE as string);
  if (!containerOf(instance, 'cache') || storage === runningSlices(instance).storage) return;
  ctx.err('Varnish is started again: the live sites do not answer for 10 to 20 seconds.');
}

function sayStorage(ctx: DockerContext, name: string, before: SliceState, after: SliceState): void {
  if (before.storage === after.storage) return;
  if (after.storage === null) ctx.out('Varnish has no storage for slices any more.');
  else ctx.out(`Varnish keeps slices in a storage of their own: up to ${after.storage} of memory, besides the pages.`);
  ctx.out('Its cache is empty now: the first request for each page reaches the server.');
  if (after.storage !== null && !after.offered) {
    ctx.out(`Nothing is offered to readers yet. Next: ${configure(name, '--offer-slices')}.`);
  }
}

function sayOffer(ctx: DockerContext, before: SliceState, after: SliceState, hasVarnish: boolean): void {
  if (before.offered && !after.offered) ctx.out('Slices are no longer offered: readers use ranges.');
  if (before.offered || !after.offered) return;
  ctx.out('Slices are offered for every site of this server.');
  if (hasVarnish) return;
  ctx.out(
    'This instance has no Varnish: only browsers keep slices, and each is read from the storage of the site. ' +
      'A cache of your own in front must keep them apart from pages itself.',
  );
}

/** After `configure` or `update`: sees that Varnish runs the rules, and tells what changed. */
export async function reportSlices(
  ctx: DockerContext,
  name: string,
  values: EnvValues,
  before: SliceState,
  timeoutMs = RULES_TIMEOUT_MS,
): Promise<void> {
  const after = slicesOf(values);
  if (after.storage !== null) {
    const problem = await waitForSliceRules(ctx, name, timeoutMs);
    if (problem !== null) throw new DockerFailure(notSeen(name, problem, after));
  }
  const hasVarnish = cacheOf(values) === 'varnish';
  if (hasVarnish) sayStorage(ctx, name, before, after);
  sayOffer(ctx, before, after, hasVarnish);
}

function notSeen(name: string, problem: string, { offered }: SliceState): string {
  const state = offered ? 'Slices are still offered' : 'Nothing is offered to readers';
  return (
    `The settings of ${name} were applied, but ${problem}. ${state}. ${whereToLook(name)} ` +
    `To go back: ${configure(name, '--cache-slices none')}.`
  );
}

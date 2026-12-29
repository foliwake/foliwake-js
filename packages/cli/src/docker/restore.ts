// `docker restore`: the archive of `docker backup` back into an instance. The engine does it (`foliwake data restore`) in a
// helper container on the data volume (helper.ts), and checks the whole archive before it changes anything.
//
// Into an instance that is here: its data; its settings stay unless --settings asks for those of the archive. On a
// computer without it: a new volume and the settings of the archive, from the archive alone. No server is started, and
// none may run.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { onInterrupt } from '../files/interrupt.js';
import { type ArchiveHead, readArchiveHead } from './archive-head.js';
import { askerOf } from './asker.js';
import { IN_HELPER, ownImage } from './backup.js';
import { DEFAULT_IMAGE } from './compose-file.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { type HelperImage, copyStep, knowsInstanceArchives, runHelper, withHelper } from './helper.js';
import { downloadMissing, imageFacts, ownPlatform } from './images.js';
import {
  type Instance,
  LABEL,
  chooseInstance,
  containerOf,
  dataVolume,
  foreignUse,
  instanceNameProblem,
} from './instance.js';
import {
  checkIncluded,
  includedDir,
  isSettingsPlaceTaken,
  placeSettings,
  withStagingFolder,
} from './restored-settings.js';
import { failureText, printable } from './runner.js';
import { hasSettings, instanceDir, readEnvFile } from './settings-files.js';

/** Where the engine puts the settings in the helper, and the data when only the settings are wanted. */
const SETTINGS_IN_HELPER = '/tmp/foliwake-settings';
const UNUSED_DATA = '/tmp/foliwake-data';

export interface RestoreRequest {
  from: string;
  /** Delete the volume's current data first. */
  replace: boolean;
  /** Take the settings of the archive, also in place of present ones. */
  settings?: boolean;
  /** The image whose engine restores, instead of the one that made the archive. */
  image?: string;
  /** Do not ask before something is replaced. */
  yes?: boolean;
}

/** The archive of a restore, looked at before anything is chosen. */
export interface Archive {
  file: string;
  head: ArchiveHead | null;
}

export async function openArchive(from: string): Promise<Archive> {
  const file = path.resolve(from);
  if (!existsSync(file)) throw new DockerUsageError(`${file} does not exist.`);
  return { file, head: await readArchiveHead(file) };
}

/**
 * The name of the instance to restore into: the one given, else the one the archive is of. An archive of the data alone
 * names none: then it is the only instance, or the one chosen in a terminal.
 */
export async function restoreName(ctx: DockerContext, given: string | undefined, { head }: Archive): Promise<string> {
  const name = given ?? head?.instance ?? (await chooseInstance(ctx, undefined, { allowDataOnly: true })).name;
  const problem = instanceNameProblem(name);
  if (problem) throw new DockerUsageError(problem);
  return name;
}

/** What a restore will do, decided before anything is changed. */
interface Plan {
  name: string;
  file: string;
  /** Null: the archive has the data alone, or cannot be read, which the engine will say. */
  whole: ArchiveHead | null;
  /** The settings of the archive are put in place. */
  withSettings: boolean;
  replacesData: boolean;
  replacesSettings: boolean;
  isNewVolume: boolean;
}

/** The states of a container in which its processes are there, or come back by themselves. */
const LIVE = ['running', 'restarting', 'paused'];

function checkStopped({ name, containers }: Instance): void {
  if (!containers.some(({ state }) => LIVE.includes(state))) return;
  throw new DockerUsageError(`${name} is running: stop it first (\`foliwake docker stop ${name}\`).`);
}

/** Whether the settings of the archive are wanted: asked for, or none are here and the archive is of this instance. */
function wantsSettings(ctx: DockerContext, instance: Instance, head: ArchiveHead | null, isAsked: boolean): boolean {
  const { name, containers, volumes } = instance;
  if (isAsked) {
    if (head) return true;
    throw new DockerUsageError(
      'This archive holds the data alone, no settings: restore it without --settings, into an instance that has them.',
    );
  }
  // Containers without settings here: another computer has these.
  if (containers.length > 0 || hasSettings(ctx.env, name)) return false;
  if (head) return head.instance === name || volumes.length === 0;
  if (volumes.length > 0) return false;
  throw new DockerUsageError(
    `There is no Foliwake instance "${name}" on this Docker engine, and this archive holds the data alone. Make the ` +
      `instance first (\`foliwake docker install ${name}\`), stop it, then restore with --replace.`,
  );
}

function checkSameInstance(name: string, { instance }: ArchiveHead): void {
  if (instance === name) return;
  throw new DockerUsageError(
    instance === null
      ? 'The compose.yaml in this archive is not one of `foliwake docker`, so its settings cannot be used here. Make ' +
          `the instance first (\`foliwake docker install ${name}\`), stop it, then restore its data with --replace.`
      : `The settings in this archive are of the instance ${printable(instance)}, not of ${name}. Restore it as ` +
          `${printable(instance)}, or restore the data alone into an instance ${name} that has its settings.`,
  );
}

async function planRestore(
  ctx: DockerContext,
  instance: Instance,
  { file, head }: Archive,
  request: RestoreRequest,
): Promise<Plan> {
  const { name } = instance;
  checkStopped(instance);
  const whole = head !== null && head.version > 1 ? head : null;
  const withSettings = wantsSettings(ctx, instance, whole, request.settings === true);
  if (withSettings) checkSameInstance(name, whole!);
  const isNewVolume = !instance.volumes.some((volume) => volume.name === dataVolume(name));
  const foreign = isNewVolume ? await foreignUse(ctx, name) : null;
  if (foreign) {
    throw new DockerUsageError(
      `The name ${name} is taken on this Docker engine by something that is not a Foliwake instance (${foreign}); ` +
        'it is left alone, and nothing was restored.',
    );
  }
  const replacesSettings = withSettings && hasSettings(ctx.env, name);
  return { name, file, whole, withSettings, replacesData: request.replace, replacesSettings, isNewVolume };
}

/** What is replaced is gone: the name typed in a terminal, --yes without one; false: cancelled. */
export async function confirmReplace(
  ctx: DockerContext,
  name: string,
  yes: boolean,
  { what = 'data', flag = '--replace' }: { what?: string; flag?: string } = {},
): Promise<boolean> {
  if (!ctx.interactive) {
    if (!yes) throw new DockerUsageError(`Without a terminal, \`restore ${flag}\` needs --yes.`);
    return true;
  }
  const typed = await askerOf(ctx).text(`Type ${name} to delete its current ${what} and restore the backup`);
  if (typed === name) return true;
  ctx.err('The name did not match; nothing was changed.');
  return false;
}

async function isConfirmed(ctx: DockerContext, plan: Plan, yes: boolean): Promise<boolean> {
  const { name, replacesData, replacesSettings } = plan;
  if (!replacesData && !replacesSettings) return true;
  if (!replacesSettings) return confirmReplace(ctx, name, yes);
  const what = replacesData ? 'data and settings' : 'settings';
  return confirmReplace(ctx, name, yes, { what, flag: replacesData ? '--replace --settings' : '--settings' });
}

const NEWER = 'name an image with --image, the one that made the backup or a newer one';
const REGISTRY_IMAGE = /^[\w][\w.:/-]*@sha256:[\w-]+$/;

/** The image that the server of the archive ran: by its digest, or, a local build, by its id on this engine. */
async function recordedImage(ctx: DockerContext, { image }: ArchiveHead, platform: string): Promise<HelperImage> {
  // The engine's guide joins several digests of one image with spaces.
  const names = [image.digest?.split(' ')[0], image.ref].filter((name) => name !== undefined && name !== null);
  const digest = names.find((name) => REGISTRY_IMAGE.test(name));
  if (digest) return { image: digest, platform };
  for (const id of names.filter((name) => /^sha256:[\w-]+$/.test(name))) {
    if (await imageFacts(ctx, id, platform)) return { image: id, platform };
  }
  const recorded = image.ref ? `ran ${printable(image.ref)}, a local build that is not on this engine` : 'is not named';
  throw new DockerUsageError(`The image of this backup ${recorded}: ${NEWER}. Nothing was changed.`);
}

/** The engine that restores a whole archive: it has to know such archives. */
async function engineFor(ctx: DockerContext, instance: Instance, head: ArchiveHead, named: string | undefined) {
  const platform = containerOf(instance, 'server')?.platform || ownPlatform(ctx);
  const helper = named ? { image: named, platform } : await recordedImage(ctx, head, platform);
  try {
    await downloadMissing(ctx, [helper.image], platform || undefined);
  } catch (error) {
    if (named || !(error instanceof DockerFailure)) throw error;
    throw new DockerFailure(`${error.message}\nIf that image is gone, ${NEWER}.`);
  }
  if (await knowsInstanceArchives(ctx, helper)) return helper;
  const made = head.engine ? ` Engine ${printable(head.engine)} made this one.` : '';
  throw new DockerUsageError(
    `The engine of ${helper.image} is older and does not know archives of a whole instance.${made} Nothing was ` +
      `changed; ${NEWER}, for example --image ${DEFAULT_IMAGE}.`,
  );
}

/** The image to restore with, which is said. */
async function chooseImage(ctx: DockerContext, instance: Instance, plan: Plan, named?: string): Promise<HelperImage> {
  const { whole } = plan;
  let helper: HelperImage;
  if (whole) helper = await engineFor(ctx, instance, whole, named);
  else if (named) helper = { image: named, platform: ownPlatform(ctx) };
  else helper = await ownImage(ctx, instance);
  const why = named ? 'named with --image' : whole ? 'the one the backup is of' : `the one of ${plan.name}`;
  ctx.err(`Restoring with the image ${helper.image} (${why}).`);
  return helper;
}

/** The data volume as Compose would make it, so that it is the instance's from the start. */
async function makeVolume(ctx: DockerContext, name: string): Promise<void> {
  const labels = {
    'com.docker.compose.project': name,
    'com.docker.compose.volume': 'data',
    [LABEL.instance]: name,
    [LABEL.role]: 'data',
  };
  const options = Object.entries(labels).flatMap(([label, value]) => ['--label', `${label}=${value}`]);
  const made = await ctx.docker.run(['volume', 'create', ...options, dataVolume(name)]);
  if (made.code !== 0) throw new DockerFailure(`The data volume could not be made: ${failureText(made)}`);
}

/** Runs `work` with the data volume there; one that was made for it goes again when it fails or is stopped. */
async function withVolume(ctx: DockerContext, { name, isNewVolume }: Plan, work: () => Promise<void>): Promise<void> {
  if (!isNewVolume) return work();
  const removal = ['volume', 'rm', dataVolume(name)];
  const release = onInterrupt(() => void ctx.docker.runNow(removal));
  try {
    await makeVolume(ctx, name);
    await work();
  } catch (error) {
    await ctx.docker.run(removal);
    throw error;
  } finally {
    release();
  }
}

/** One run of the engine's restore. */
interface EngineRestore {
  image: HelperImage;
  /** Whether the data goes into the volume; false: only the settings are taken out. */
  toVolume: boolean;
  /** Where the settings go on this computer; null: they stay in the archive. */
  settingsTo: string | null;
}

/** What a signal leaves of an instance that was there before. */
function outcomeOf({ name, file, withSettings, isNewVolume }: Plan, state: 'before' | 'during' | 'after'): string {
  if (isNewVolume) return `Nothing of ${name} was restored.`;
  const again = `foliwake docker restore ${name} --from ${file} --replace${withSettings ? ' --settings' : ''}`;
  const data = {
    before: 'its data is unchanged',
    during: `its data may be restored only in part. Before you start it, restore it again: \`${again}\``,
    after: 'its data is restored',
  };
  return `${name} is stopped, as before; ${data[state]}.`;
}

async function engineRestore(ctx: DockerContext, plan: Plan, { image, toVolume, settingsTo }: EngineRestore) {
  const { name, file } = plan;
  const args = ['data', 'restore', '--data', toVolume ? '/data' : UNUSED_DATA, '--from', IN_HELPER];
  if (toVolume && plan.replacesData) args.push('--replace');
  if (settingsTo !== null) args.push('--settings', SETTINGS_IN_HELPER);
  let state: 'before' | 'during' | 'after' = 'before';
  const volume = toVolume ? dataVolume(name) : null;
  const stopped = (): string => outcomeOf(plan, state);
  // As root: the archive's files get back their owner (the image's user); the helper has no network.
  await withHelper(ctx, { instance: name, image, volume, user: '0', args, stopped }, async (helper) => {
    const words = { doing: `Copying ${file} into Docker`, failed: 'The backup could not be copied in' };
    await copyStep(ctx, words, file, `${helper}:${IN_HELPER}`);
    if (toVolume) state = 'during';
    const doing = toVolume ? `Restoring the data of ${name}` : `Reading the settings of ${name} in the backup`;
    await runHelper(ctx, helper, 'restore', doing);
    if (toVolume) state = 'after';
    if (settingsTo === null) return;
    const out = { doing: `Copying the settings of ${name}`, failed: 'The settings could not be copied out' };
    await copyStep(ctx, out, `${helper}:${SETTINGS_IN_HELPER}/.`, settingsTo);
  });
}

/** The data and the settings. The settings take their place last, when the data is there. */
async function restoreBoth(ctx: DockerContext, plan: Plan, image: HelperImage): Promise<void> {
  await withStagingFolder(ctx.env, async (staging) => {
    // The engine takes both in one run only where nothing is. Else the settings are read first, and looked at.
    if (plan.replacesData || isSettingsPlaceTaken(ctx.env, plan.name)) {
      await engineRestore(ctx, plan, { image, toVolume: false, settingsTo: staging });
      checkIncluded(ctx, plan.name, staging);
      await engineRestore(ctx, plan, { image, toVolume: true, settingsTo: null });
    } else {
      await engineRestore(ctx, plan, { image, toVolume: true, settingsTo: staging });
    }
    placeSettings(ctx, plan.name, staging);
  });
}

/** What .env says of the image, for a person to check; a file edited by hand is no reason to fail now. */
async function imageInSettings(ctx: DockerContext, name: string): Promise<string | null> {
  return readEnvFile(ctx.env, name).then(
    (files) => files?.values.FOLIWAKE_IMAGE ?? null,
    () => null,
  );
}

async function tellWithSettings(ctx: DockerContext, plan: Plan, instance: Instance): Promise<void> {
  const { name, file, whole } = plan;
  const image = await imageInSettings(ctx, name);
  const start = instance.containers.length > 0 ? 'update' : 'start';
  const ran = whole?.image.ref ? ` Its server ran ${printable(whole.image.ref)}.` : '';
  ctx.out(`Restored ${name} from ${file}: its data (volume ${dataVolume(name)}) and its settings.`);
  ctx.out(`The backup is of ${printable(whole?.madeAt ?? 'an unknown time')}.${ran} No server was started. Next:`);
  ctx.out(`  1. Check ${path.join(instanceDir(ctx.env, name), '.env')}: addresses, ports, storage, and the image`);
  ctx.out(`     (FOLIWAKE_IMAGE is ${image ? printable(image) : 'not set'}).`);
  ctx.out('     The old server must not run any more: two servers must not publish into the same buckets.');
  ctx.out(`  2. foliwake docker compare ${name}   # each site against its bucket; changes nothing`);
  ctx.out(
    `  3. foliwake docker ${start} ${name}   # ${start === 'update' ? 'applies the settings and ' : ''}starts it`,
  );
  const included = includedDir(ctx.env, name);
  if (existsSync(included)) ctx.out(`The files that the backup took along are in ${included}.`);
}

/** `docker restore [name] --from FILE [--replace] [--settings] [--image REF]`, under the lock of the instance. */
export async function runRestore(
  ctx: DockerContext,
  instance: Instance,
  request: RestoreRequest,
  archive?: Archive,
): Promise<number> {
  const plan = await planRestore(ctx, instance, archive ?? (await openArchive(request.from)), request);
  if (!(await isConfirmed(ctx, plan, request.yes === true))) return 130;
  const image = await chooseImage(ctx, instance, plan, request.image);
  await withVolume(ctx, plan, () =>
    plan.withSettings
      ? restoreBoth(ctx, plan, image)
      : engineRestore(ctx, plan, { image, toVolume: true, settingsTo: null }),
  );
  if (plan.withSettings) {
    await tellWithSettings(ctx, plan, instance);
    return 0;
  }
  const { name, file } = plan;
  const start = instance.containers.length > 0 ? `foliwake docker start ${name}` : `foliwake docker install ${name}`;
  const next = hasSettings(ctx.env, name) ? `foliwake docker start ${name}` : start;
  ctx.out(`Restored ${file} into the data of ${name}. Start it with \`${next}\`.`);
  if (plan.whole)
    ctx.out('The settings in the backup were not used: those of the instance stay (--settings takes them).');
  return 0;
}

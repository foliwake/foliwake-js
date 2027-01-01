// `docker restore`: the archive of `docker backup` back into an instance. The engine does it (`foliwake data restore`)
// in a helper container on the data volume (helper.ts), and checks the whole archive before it changes anything.
//
// Where nothing of the instance is: a new volume and the settings of the archive, from the archive alone, in one run of
// the engine. Into an instance that is here: only its data; its settings stay. No server is started, and none may run.
//
// The archive is copied into a private folder first, and only that copy is read: what was looked at is restored.
import { constants, existsSync, statSync } from 'node:fs';
import { chmod, copyFile } from 'node:fs/promises';
import path from 'node:path';

import { type ArchiveHead, readArchiveHead } from './archive-head.js';
import { askerOf } from './asker.js';
import { IN_HELPER } from './backup.js';
import { DEFAULT_IMAGE } from './compose-file.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { type HelperImage, copyStep, runHelper, withHelper } from './helper.js';
import { imageFacts } from './images.js';
import {
  type Instance,
  chooseInstance,
  containerOf,
  dataVolume,
  findInstance,
  foreignUse,
  instanceNameProblem,
} from './instance.js';
import { type ImageToRun, chooseRestoreImage, exactImage, imageToRun, isOwnImage, isOwnTag } from './restore-image.js';
import { withNewVolume } from './restore-volume.js';
import { includedDir, placeSettings, prepareSettings, withStagingFolder } from './restored-settings.js';
import { printable } from './runner.js';
import { hasSettings, instanceDir } from './settings-files.js';
import { shellWord } from './shell-word.js';
import { step } from './step.js';
import { COMMAND } from '../settings.js';

/** Where the engine puts the settings in the helper. */
const SETTINGS_IN_HELPER = '/tmp/foliwake-settings';

export interface RestoreRequest {
  /** Delete the volume's current data. */
  replace: boolean;
  /** The image whose engine restores, instead of the one that the backup is of. */
  image?: string;
  /** Do not ask before the data is replaced. */
  yes?: boolean;
}

/** The archive of a restore: the private copy, and what its beginning says. */
export interface Archive {
  /** As the person knows it: its file here, or its name in the bucket. */
  file: string;
  /** The flags that name it to `docker restore` once more. */
  again: string;
  copy: string;
  /** The private folder of the copy, for what else this restore has to put down. */
  folder: string;
  head: ArchiveHead | null;
}

/** Copies the archive, at once where the file system can share the bytes. */
async function copyPrivately(ctx: DockerContext, file: string, copy: string): Promise<void> {
  await step(ctx, { doing: `Reading ${file}` }, async () => {
    try {
      await copyFile(file, copy, constants.COPYFILE_FICLONE);
      await chmod(copy, 0o600);
    } catch (error) {
      const { message } = error as Error;
      throw new DockerFailure(`A private copy of the backup could not be made; nothing was changed. ${message}`);
    }
  });
}

/** Runs `work` with a private copy of the archive, which is gone afterwards. */
export async function withArchive<T>(
  ctx: DockerContext,
  from: string,
  work: (archive: Archive) => Promise<T>,
): Promise<T> {
  const file = path.resolve(from);
  const stats = statSync(file, { throwIfNoEntry: false });
  if (!stats) throw new DockerUsageError(`${file} does not exist.`);
  if (!stats.isFile()) throw new DockerUsageError(`${file} is not a file.`);
  return withStagingFolder(ctx.env, async (folder) => {
    const copy = path.join(folder, 'archive.tar.gz');
    await copyPrivately(ctx, file, copy);
    return work({ file, again: `--from ${shellWord(file)}`, copy, folder, head: await readArchiveHead(copy) });
  });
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
  archive: Archive;
  /** Null: the archive has the data alone, or cannot be read, which the engine will say. */
  whole: ArchiveHead | null;
  /** Nothing of the instance is here: its settings come from the archive too. */
  withSettings: boolean;
  replacesData: boolean;
  isNewVolume: boolean;
}

/** The states of a container in which its processes are there, or come back by themselves. */
const LIVE = ['running', 'restarting', 'paused'];

function checkStopped({ name, containers }: Instance): void {
  if (!containers.some(({ state }) => LIVE.includes(state))) return;
  throw new DockerUsageError(`${name} is running: stop it first (\`${COMMAND} docker stop ${name}\`).`);
}

const hasVolume = ({ name, volumes }: Instance): boolean => volumes.some((volume) => volume.name === dataVolume(name));

/** Refuses the settings of an archive that are of another instance, or not of `foliwake docker`. */
function checkSameInstance(name: string, { instance }: ArchiveHead): void {
  if (instance === name) return;
  throw new DockerUsageError(
    instance === null
      ? 'The compose.yaml in this archive is not one of `foliwake docker`, so its settings cannot be used here. Make ' +
          `the instance first (\`${COMMAND} docker install ${name}\`), stop it, then restore its data with --replace.`
      : `The settings in this archive are of the instance ${printable(instance)}, not of ${name}. Restore it as ` +
          `${printable(instance)}, or restore the data alone into an instance ${name} that has its settings.`,
  );
}

/** Whether the settings of the archive are used: only where nothing of the instance is. */
function usesSettings(
  ctx: DockerContext,
  instance: Instance,
  whole: ArchiveHead | null,
  { replace }: RestoreRequest,
): boolean {
  const { name, containers } = instance;
  // Containers without settings here: another computer has these.
  if (containers.length > 0 || hasSettings(ctx.env, name)) return false;
  if (hasVolume(instance)) {
    if (replace || !whole) return false;
    throw new DockerUsageError(
      `Only the data of ${name} is here, without its settings. For all that is in the backup, remove that data first ` +
        `(\`${COMMAND} docker remove ${name} --delete-data\`; the backups stay) and restore again. ` +
        'For the data alone: ' +
        '--replace.',
    );
  }
  if (!whole) {
    throw new DockerUsageError(
      `There is no Foliwake instance "${name}" on this Docker engine, and this archive has no settings for one. Make ` +
        `the instance first (\`${COMMAND} docker install ${name}\`), stop it, then restore with --replace.`,
    );
  }
  checkSameInstance(name, whole);
  const included = includedDir(ctx.env, name);
  if (existsSync(included)) throw new DockerUsageError(`${included} is in the way: move it away, then restore again.`);
  return true;
}

async function planRestore(
  ctx: DockerContext,
  instance: Instance,
  archive: Archive,
  request: RestoreRequest,
): Promise<Plan> {
  const { name } = instance;
  const { head } = archive;
  checkStopped(instance);
  const whole = head !== null && head.version > 1 ? head : null;
  const withSettings = usesSettings(ctx, instance, whole, request);
  const isNewVolume = !hasVolume(instance);
  const foreign = isNewVolume ? await foreignUse(ctx, name) : null;
  if (foreign) {
    throw new DockerUsageError(
      `The name ${name} is taken on this Docker engine by something that is not a Foliwake instance (${foreign}); ` +
        'it is left alone, and nothing was restored.',
    );
  }
  return { name, archive, whole, withSettings, replacesData: request.replace && !isNewVolume, isNewVolume };
}

function checkYes({ interactive }: DockerContext, yes: boolean): void {
  if (!interactive && !yes) throw new DockerUsageError('Without a terminal, `restore --replace` needs --yes.');
}

/**
 * Refuses what would be refused after the archive is there, before a long download. Only an instance that a person
 * `named` is looked at: which one the archive is of says the archive alone.
 */
export async function checkBeforeFetch(
  ctx: DockerContext,
  named: string | undefined,
  { replace, yes = false }: RestoreRequest,
): Promise<void> {
  if (replace) checkYes(ctx, yes);
  if (named === undefined) return;
  const problem = instanceNameProblem(named);
  if (problem) throw new DockerUsageError(problem);
  const instance = await findInstance(ctx, named);
  checkStopped(instance);
  if (replace || !hasVolume(instance)) return;
  throw new DockerUsageError(
    `The data of ${named} is here already, and nothing was fetched. --replace puts the copy in its place. To take ` +
      `the settings of the copy too, remove the instance with its data first (\`${COMMAND} docker remove ${named} ` +
      '--delete-data`).',
  );
}

/** --replace deletes the volume's data: the name typed in a terminal, --yes without one; false: cancelled. */
export async function confirmReplace(ctx: DockerContext, name: string, yes: boolean): Promise<boolean> {
  checkYes(ctx, yes);
  if (!ctx.interactive) return true;
  const typed = await askerOf(ctx).text(`Type ${name} to delete its current data and restore the backup`);
  if (typed === name) return true;
  ctx.err('The name did not match; nothing was changed.');
  return false;
}

type Progress = 'before' | 'during' | 'after';

/** What a signal leaves. */
function outcomeOf({ name, archive, isNewVolume }: Plan, progress: Progress, image: string | undefined): string {
  if (isNewVolume) return `Nothing of ${name} was restored.`;
  const named = image ? ` --image ${shellWord(image)}` : '';
  const again = `${COMMAND} docker restore ${name} ${archive.again} --replace${named}`;
  const data = {
    before: 'its data is unchanged',
    during: `its data may be restored only in part. Before you start it, restore it again: \`${again}\``,
    after: 'its data is restored',
  };
  return `${name} is stopped, as before; ${data[progress]}.`;
}

/** Runs the engine's restore once. `settingsTo`: where the settings go on this computer; null: they are not used. */
async function engineRestore(
  ctx: DockerContext,
  plan: Plan,
  { image, named, settingsTo }: { image: HelperImage; named: string | undefined; settingsTo: string | null },
): Promise<void> {
  const { name, archive } = plan;
  const args = ['data', 'restore', '--data', '/data', '--from', IN_HELPER];
  if (plan.replacesData) args.push('--replace');
  if (settingsTo !== null) args.push('--settings', SETTINGS_IN_HELPER);
  let progress: Progress = 'before';
  const stopped = (): string => outcomeOf(plan, progress, named);
  // As root: the archive's files get back their owner (the image's user); the helper has no network.
  const request = { instance: name, image, volume: dataVolume(name), user: '0', args, stopped };
  await withHelper(ctx, request, async (helper) => {
    const words = { doing: `Copying ${archive.file} into Docker`, failed: 'The backup could not be copied in' };
    await copyStep(ctx, words, archive.copy, `${helper}:${IN_HELPER}`);
    progress = 'during';
    await runHelper(ctx, helper, 'restore', `Restoring the data of ${name}`);
    progress = 'after';
    if (settingsTo === null) return;
    const out = { doing: `Copying the settings of ${name}`, failed: 'The settings could not be copied out' };
    await copyStep(ctx, out, `${helper}:${SETTINGS_IN_HELPER}/.`, settingsTo);
  });
}

/** How an instance that was brought back is looked at and started. `before`: the image its .env named in the backup. */
function tellNext(ctx: DockerContext, plan: Plan, { exact, isOfBackup }: ImageToRun, before: string | null): void {
  const { name, archive, whole } = plan;
  const recorded = whole && (exactImage(whole) ?? whole.image.ref);
  const ref = whole?.image.ref ? ` Its server ran ${printable(whole.image.ref)}.` : '';
  ctx.out(`Restored ${name} from ${archive.file}: its data (volume ${dataVolume(name)}) and its settings.`);
  ctx.out(`The backup is of ${printable(whole?.madeAt ?? 'an unknown time')}.${ref} No server was started. Next:`);
  ctx.out(`  1. Check ${path.join(instanceDir(ctx.env, name), '.env')}: addresses, ports, storage.`);
  if (isOfBackup) ctx.out(`     FOLIWAKE_IMAGE names the exact image that ran, ${exact}.`);
  else {
    ctx.out(`     FOLIWAKE_IMAGE names the image you gave with --image, ${exact}, not the one that ran:`);
    ctx.out(
      `     ${printable(recorded ?? 'not named')}. An image that only an archive names is not started by itself.`,
    );
  }
  ctx.out('     The old server must not run any more: two servers must not publish into the same buckets.');
  ctx.out(`  2. ${COMMAND} docker compare ${name}   # each site against its bucket; changes nothing`);
  ctx.out(`  3. ${COMMAND} docker start ${name}`);
  const isTag = before !== null && isOwnTag(before);
  ctx.out('It stays on that image. To follow releases again, once it runs:');
  ctx.out(`  ${COMMAND} docker update ${name} --image ${isTag ? before : DEFAULT_IMAGE}`);
  const included = includedDir(ctx.env, name);
  if (existsSync(included)) ctx.out(`The files that the backup took along are in ${included}.`);
}

/** The data and the settings, where nothing of the instance is. The settings take their place after the data. */
async function restoreWhole(ctx: DockerContext, plan: Plan, image: HelperImage, named?: string): Promise<void> {
  const settings = path.join(plan.archive.folder, 'settings');
  const toRun = await imageToRun(ctx, plan.whole!, image);
  let before: string | null = null;
  await withNewVolume(ctx, plan.name, async () => {
    await engineRestore(ctx, plan, { image, named, settingsTo: settings });
    before = await prepareSettings(ctx, plan.name, settings, toRun.exact);
    await placeSettings(ctx.env, plan.name, settings);
  });
  tellNext(ctx, plan, toRun, before);
}

/** Says so when the instance runs another image than the one its restored data is of. */
async function tellOtherImage(ctx: DockerContext, instance: Instance, whole: ArchiveHead): Promise<void> {
  const exact = exactImage(whole);
  const server = containerOf(instance, 'server');
  if (exact === null || !isOwnImage(exact) || !server) return;
  if ((await imageFacts(ctx, server.imageId, server.platform))?.digest === exact) return;
  ctx.out(`The backup is of another image than the one of ${instance.name}. To run that one instead of a plain start:`);
  ctx.out(`  ${COMMAND} docker update ${instance.name} --image ${exact}`);
}

async function restoreData(
  ctx: DockerContext,
  plan: Plan,
  instance: Instance,
  image: HelperImage,
  named?: string,
): Promise<void> {
  const { name, archive, whole, isNewVolume } = plan;
  const restore = () => engineRestore(ctx, plan, { image, named, settingsTo: null });
  await (isNewVolume ? withNewVolume(ctx, name, restore) : restore());
  const isStartable = instance.containers.length > 0 || hasSettings(ctx.env, name);
  const verb = isStartable ? 'start' : 'install';
  ctx.out(`Restored ${archive.file} into the data of ${name}. Start it with \`${COMMAND} docker ${verb} ${name}\`.`);
  if (!whole) return;
  ctx.out(
    'The settings in the backup were not used. To take them too, remove the instance with its data first ' +
      `(\`${COMMAND} docker remove ${name} --delete-data\`; the backups stay) and restore again.`,
  );
  await tellOtherImage(ctx, instance, whole);
}

/** `docker restore [name] --from FILE [--replace] [--image REF]`, under the lock of the instance. */
export async function runRestore(
  ctx: DockerContext,
  instance: Instance,
  archive: Archive,
  request: RestoreRequest,
): Promise<number> {
  const plan = await planRestore(ctx, instance, archive, request);
  if (plan.replacesData && !(await confirmReplace(ctx, plan.name, request.yes === true))) return 130;
  const { whole, replacesData } = plan;
  const { image: named } = request;
  const image = await chooseRestoreImage(ctx, instance, { whole, named, replaces: replacesData });
  if (plan.withSettings) await restoreWhole(ctx, plan, image, named);
  else await restoreData(ctx, plan, instance, image, named);
  return 0;
}

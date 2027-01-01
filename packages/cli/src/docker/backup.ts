// `docker backup`: an instance as one .tar.gz on this computer. The engine makes it (`foliwake data backup`), in a
// helper container of the instance's own image with the data volume mounted (helper.ts), while the server may run.
//
// The archive holds what brings a lost instance back: the data, its .env and compose.yaml, the files `--include` names,
// and which image ran. An engine that is older archives the data alone, which is said. It holds the server's secrets:
// it is private (0600) from its first byte.
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
} from 'node:fs';
import path from 'node:path';

import { onInterrupt } from '../files/interrupt.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { serverEnvironment } from './env-verify.js';
import { type HelperImage, copyStep, knowsInstanceArchives, runHelper, withHelper } from './helper.js';
import { downloadMissing, imageFacts } from './images.js';
import { type Instance, containerOf, dataVolume } from './instance.js';
import { type Mounted, checkEngineIsHere, mountOf } from './mounts.js';
import { composePlatform } from './platform.js';
import { type DockerResult, failureText, printable } from './runner.js';
import { backupEnvFile, backupsDir, instanceDir, readEnvFile } from './settings-files.js';
import { shellWord } from './shell-word.js';
import { step } from './step.js';
import { COMMAND } from '../settings.js';

/** The archive in the helper. */
export const IN_HELPER = '/tmp/foliwake-backup.tar.gz';
/** The folder in the helper where the settings lie: it is in every image, `docker cp` makes none. */
const SETTINGS_IN_HELPER = '/tmp';
/** Included files keep their whole path below this folder of the helper, away from the image's own files. */
const INCLUDED_IN_HELPER = '/host';

/** The image that the instance's engine is run in: the server's, else the one of its settings. */
export async function ownImage(ctx: DockerContext, instance: Instance): Promise<HelperImage> {
  const server = containerOf(instance, 'server');
  if (server) return { image: server.imageId, platform: server.platform };
  const image = (await readEnvFile(ctx.env, instance.name))?.values.FOLIWAKE_IMAGE;
  if (!image) throw new DockerUsageError(`${instance.name} has no server container and no image in its settings.`);
  return { image, platform: composePlatform(ctx, await serverEnvironment(ctx, instance.name)) };
}

const existsAlready = (file: string) => new DockerUsageError(`${file} exists already; choose another --out.`);

/** Moves the finished file to its place, never over one that came there meanwhile. */
function putNew(from: string, file: string): void {
  try {
    linkSync(from, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || existsSync(file)) throw existsAlready(file);
    renameSync(from, file); // a file system without links
  }
}

const inGigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

/** Refuses the copy when the archive does not fit; when Docker does not tell its size, the copy itself finds out. */
export async function checkRoom(ctx: DockerContext, helper: string, folder: string, advice: string): Promise<void> {
  // All that a helper writes into its own layer is the archive.
  const inspected = await ctx.docker.run(['container', 'inspect', '--size', '--format', '{{.SizeRw}}', helper]);
  const size = Number(inspected.stdout.trim() || Number.NaN);
  const { bavail, bsize } = statfsSync(folder);
  const free = bavail * bsize;
  if (inspected.code !== 0 || !(size > free)) return;
  throw new DockerFailure(
    `The backup does not fit into ${folder}: it has ${inGigabytes(size)}, ${inGigabytes(free)} are free. ` +
      `Nothing was written; ${advice}.`,
  );
}

/**
 * Copies the archive out of the helper to the new file `file`. It is written in a private folder of this run beside
 * it, and moved when it is whole: a failure or a signal removes that folder and nothing else.
 */
async function copyOut(ctx: DockerContext, helper: string, file: string): Promise<void> {
  await checkRoom(ctx, helper, path.dirname(file), 'choose another place with --out');
  const folder = mkdtempSync(path.join(path.dirname(file), '.foliwake-backup-'));
  const removeFolder = (): void => rmSync(folder, { recursive: true, force: true });
  const release = onInterrupt(removeFolder);
  try {
    const part = path.join(folder, 'part');
    const words = { doing: `Copying the backup to ${file}`, failed: 'The backup could not be copied out' };
    await copyStep(ctx, words, `${helper}:${IN_HELPER}`, part);
    chmodSync(part, 0o600);
    putNew(part, file);
  } finally {
    removeFolder();
    release();
  }
}

/** `<instance folder>/backups/<UTC time>.tar.gz` on this computer. */
export function defaultBackupFile(env: NodeJS.ProcessEnv, name: string, now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  return path.join(backupsDir(env, name), `${name}-${stamp}.tar.gz`);
}

/** The new file of a backup, its folder made. Only the folder of the default place is ours to make private. */
function newBackupFile(ctx: DockerContext, name: string, out: string | undefined): string {
  const file = path.resolve(out ?? defaultBackupFile(ctx.env, name));
  if (existsSync(file)) throw existsAlready(file);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (out === undefined) chmodSync(path.dirname(file), 0o700);
  return file;
}

/** A file of this computer that the archive takes along; `target`: where the helper has it. */
type Included = Mounted;

/** What SQLite keeps beside a database that is in use, or was when its program was killed. */
const SIDE_FILES = ['-wal', '-journal'];

function includedFile(given: string): Included {
  const file = path.resolve(given);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new DockerUsageError(`--include ${given}: there is no such file on this computer.`);
  }
  const beside = SIDE_FILES.map((end) => `${file}${end}`).find(
    (side) => statSync(side, { throwIfNoEntry: false })?.size,
  );
  if (beside) {
    throw new DockerUsageError(
      `--include ${given}: it is a database in use (${path.basename(beside)} holds its last changes). ` +
        'Include a finished dump of it.',
    );
  }
  // `C:\proxy\Caddyfile` → `/C/proxy/Caddyfile`
  const steps = file.replace(/^([A-Za-z]):\\/, '$1\\').split(path.sep);
  return { source: realpathSync(file), target: `${INCLUDED_IN_HELPER}/${steps.filter(Boolean).join('/')}` };
}

/** Whether both names are of one file, also by a link of either kind. */
function isSameFile(one: string, two: string): boolean {
  const [a, b] = [one, two].map((file) => statSync(file, { bigint: true, throwIfNoEntry: false }));
  return a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino;
}

async function includedFiles(ctx: DockerContext, name: string, given: readonly string[]): Promise<Included[]> {
  if (given.length === 0) return [];
  await checkEngineIsHere(ctx, '--include', ' Without --include the backup works there too.');
  const files = given.map(includedFile);
  // Whoever has the archive must not have the key of the bucket with the copies.
  if (files.some(({ source }) => isSameFile(source, backupEnvFile(ctx.env, name)))) {
    throw new DockerUsageError('--include: backup.env holds the key of the backups and does not belong into one.');
  }
  return files;
}

/** The image the server runs, for the manifest: its name, and its digest, or the id of a local build. */
async function runningImage(ctx: DockerContext, instance: Instance, own: HelperImage): Promise<string[]> {
  const ref = containerOf(instance, 'server')?.image ?? own.image;
  const facts = await imageFacts(ctx, own.image, own.platform);
  const digest = facts?.digest ?? facts?.id;
  return ['--image', ref, ...(digest ? ['--image-digest', digest] : [])];
}

/** Who makes the archive, and of what. */
type Maker = { image: HelperImage; isWhole: true } | { image: HelperImage; isWhole: false; why: string };

/**
 * The instance's own engine makes its archive. When that is too old for a whole one, the engine that an update switches
 * to does (`next`); when no engine here can, the data alone is archived.
 */
async function chooseMaker(
  ctx: DockerContext,
  instance: Instance,
  own: HelperImage,
  next: HelperImage | undefined,
): Promise<Maker> {
  const image = next ?? own;
  const dir = instanceDir(ctx.env, instance.name);
  const isHere = ['.env', 'compose.yaml'].every((file) => existsSync(path.join(dir, file)));
  if (!isHere) return { image, isWhole: false, why: `they are not on this computer (${dir})` };
  if (next === undefined) await downloadMissing(ctx, [own.image], own.platform || undefined);
  for (const candidate of next ? [own, next] : [own]) {
    // The engine may have lost the image of a container that still runs.
    if (!(await imageFacts(ctx, candidate.image, candidate.platform))) continue;
    if (await knowsInstanceArchives(ctx, candidate)) return { image: candidate, isWhole: true };
  }
  return { image, isWhole: false, why: 'its Foliwake engine is older and cannot archive them' };
}

/** Says what the archive lacks; refuses when files were asked for that it cannot take. */
function tellDataAlone(ctx: DockerContext, { name }: Instance, why: string, include: readonly Included[]): void {
  if (include.length > 0) {
    throw new DockerUsageError(`--include is not possible for ${name}: ${why}. No backup was made.`);
  }
  ctx.err(
    `The settings of ${name} are NOT in this backup, only its data: ${why}. A lost server needs its .env as well: ` +
      'keep a private copy of it yourself.',
  );
}

/** What the engine said while it worked, such as a copy that it had to make again. */
function tellNotes(ctx: DockerContext, { stderr }: DockerResult): void {
  for (const line of stderr.split('\n').filter((each) => each.trim() !== '')) ctx.err(`  ${printable(line)}`);
}

export interface BackupRequest {
  /** The new archive (default: defaultBackupFile). */
  out?: string;
  /** Files of this computer to take along. */
  include?: readonly string[];
  /** The image that `docker update` switches to: it makes the backup when the present one cannot make a whole one. */
  next?: HelperImage;
  /** Refuse, before anything is made, when only the data could be saved. */
  mustBeWhole?: boolean;
}

export interface MadeBackup {
  file: string;
  /** With the settings and the image; false: the data alone. */
  isWhole: boolean;
}

/** Copies the settings into the helper: a mount would need the folder where the engine runs. */
async function copySettingsIn(ctx: DockerContext, { name }: Instance, helper: string): Promise<void> {
  await step(ctx, { doing: `Reading the settings of ${name}` }, async (signal) => {
    for (const file of ['.env', 'compose.yaml']) {
      const source = realpathSync(path.join(instanceDir(ctx.env, name), file));
      const copied = await ctx.docker.run(['cp', source, `${helper}:${SETTINGS_IN_HELPER}/${file}`], { signal });
      if (copied.code === 0) continue;
      throw new DockerFailure(`The settings could not be copied into the helper: ${failureText(copied)}`);
    }
  });
}

/** Writes the backup of the instance to a new file on this computer. */
export async function backupInstance(
  ctx: DockerContext,
  instance: Instance,
  { out, include = [], next, mustBeWhole = false }: BackupRequest = {},
): Promise<MadeBackup> {
  const { name } = instance;
  const included = await includedFiles(ctx, name, include);
  const own = await ownImage(ctx, instance);
  const maker = await chooseMaker(ctx, instance, own, next);
  if (!maker.isWhole && mustBeWhole) {
    throw new DockerUsageError(
      `The settings of ${name} cannot be saved: ${maker.why}. The data alone does not bring a lost server back. ` +
        'No backup was made.',
    );
  }
  if (!maker.isWhole) tellDataAlone(ctx, instance, maker.why, included);
  const file = newBackupFile(ctx, name, out);
  const args = ['data', 'backup', '--data', '/data', '--out', IN_HELPER];
  if (maker.isWhole) {
    args.push('--instance', SETTINGS_IN_HELPER, ...(await runningImage(ctx, instance, own)));
    for (const { target } of included) args.push('--include', target);
  }
  let outcome = 'No backup was written.';
  const request = {
    instance: name,
    image: maker.image,
    volume: dataVolume(name),
    mounts: included.map(mountOf),
    // As root: the settings and the included files are private files of somebody else.
    user: maker.isWhole ? '0' : undefined,
    args,
    stopped: () => outcome,
  };
  await withHelper(ctx, request, async (helper) => {
    if (maker.isWhole) await copySettingsIn(ctx, instance, helper);
    tellNotes(ctx, await runHelper(ctx, helper, 'backup', `Backing up ${maker.isWhole ? '' : 'the data of '}${name}`));
    await copyOut(ctx, helper, file);
    outcome = maker.isWhole
      ? `The backup is whole: ${file}.`
      : `The backup is written, without the settings of ${name}: ${file}.`;
  });
  return { file, isWhole: maker.isWhole };
}

/** `docker backup [name] [--out FILE] [--include FILE …]`: exit 1 when the backup is not of the whole instance. */
export async function runBackup(
  ctx: DockerContext,
  instance: Instance,
  out?: string,
  include: readonly string[] = [],
): Promise<number> {
  const { file, isWhole } = await backupInstance(ctx, instance, { out, include });
  if (!isWhole) {
    ctx.out(`Backed up the data of ${instance.name} to ${file} (private: it holds the server's secrets).`);
    ctx.out(
      `Restore it with \`${COMMAND} docker restore ${instance.name} --from ${shellWord(file)}\` ` +
        '(the instance stopped).',
    );
    ctx.err(`This backup is not whole: the settings of ${instance.name} are not in it (exit code 1).`);
    return 1;
  }
  const what = include.length > 0 ? 'its data, its settings and the included files' : 'its data and its settings';
  ctx.out(`Backed up ${instance.name}, ${what}, to ${file} (private: it holds the server's secrets).`);
  ctx.out(
    `Keep a copy away from this computer. \`${COMMAND} docker restore --from ${shellWord(path.basename(file))}\` ` +
      'brings the instance back, on a new computer too.',
  );
  return 0;
}

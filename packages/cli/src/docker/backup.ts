// `docker backup` and `docker restore`: the data volume of an instance as one .tar.gz on this computer
// (src/server/data-backup.ts does the work, inside a helper container of the instance's own image with the
// volume mounted). The helper has no network and no labels of the instance; it is removed afterwards.
// A backup may run while the server runs (its databases are copied consistently); a restore refuses
// while the server runs. Archives hold the server's secrets: they are written 0600.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

import { onInterrupt } from '../files/interrupt.js';
import { askerOf } from './asker.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { downloadMissing } from './images.js';
import { type Instance, containerOf, dataVolume } from './instance.js';
import { type DockerResult, failureText } from './runner.js';
import { serverEnvironment } from './env-verify.js';
import { composePlatform } from './platform.js';
import { instanceDir, readEnvFile } from './settings-files.js';
import { step } from './step.js';

const IN_HELPER = '/tmp/foliwake-backup.tar.gz';

/** An image on the engine and the platform to run it for (`''`: the one docker takes itself). */
export interface HelperImage {
  image: string;
  platform: string;
}

/** The image the helper runs: the server's, else the one of the instance's settings. */
async function helperImage(ctx: DockerContext, instance: Instance): Promise<HelperImage> {
  const server = containerOf(instance, 'server');
  if (server) return { image: server.imageId, platform: server.platform };
  const image = (await readEnvFile(ctx.env, instance.name))?.values.FOLIWAKE_IMAGE;
  if (!image) throw new DockerUsageError(`${instance.name} has no server container and no image in its settings.`);
  return { image, platform: composePlatform(ctx, await serverEnvironment(ctx, instance.name)) };
}

interface HelperOptions {
  user?: string;
  /** The image to run (default: helperImage). */
  image?: HelperImage;
  /** After a signal has ended the work and the helper is gone: puts the rest right; what to say. */
  stopped(): string;
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Removes the helper, running or not, while a signal ends this process. A `docker create` that the signal met can still
 * make the container, so one that is not there is looked for a little longer (`isMade` false).
 */
function removeHelperNow(ctx: DockerContext, name: string, isMade: boolean): void {
  let removed = ctx.docker.runNow(['rm', '-f', name]);
  for (let i = 0; !isMade && removed.stdout.trim() !== name && i < 5; i++) {
    pause(200);
    removed = ctx.docker.runNow(['rm', '-f', name]);
  }
  if (removed.code === 0 || /no such container/i.test(removed.stderr)) return;
  ctx.err(`The helper container is still there: \`docker rm -f ${name}\` removes it (${failureText(removed)}).`);
}

/**
 * Runs `work` with a helper made by `docker create` on the data volume, to run `foliwake <args>`. The helper is removed
 * afterwards, also when a signal ends this process.
 */
async function withHelper(
  ctx: DockerContext,
  instance: Instance,
  args: readonly string[],
  { user, image: given, stopped }: HelperOptions,
  work: (helper: string) => Promise<void>,
): Promise<void> {
  const { image, platform } = given ?? (await helperImage(ctx, instance));
  await downloadMissing(ctx, [image], platform || undefined);
  const name = `${instance.name}-data-${randomBytes(4).toString('hex')}`;
  const volume = `${dataVolume(instance.name)}:/data`;
  const options = ['--name', name, '--network', 'none', '-v', volume];
  if (platform) options.push('--platform', platform);
  if (user) options.push('--user', user);
  const making = new AbortController();
  let isMade = false;
  const release = onInterrupt(() => {
    making.abort();
    removeHelperNow(ctx, name, isMade);
    ctx.err(stopped());
  });
  try {
    const created = await ctx.docker.run(['create', ...options, image, ...args], { signal: making.signal });
    if (created.code !== 0) throw new DockerFailure(`The helper container could not be made: ${failureText(created)}`);
    isMade = true;
    await work(name);
  } finally {
    if (isMade) await removeHelper(ctx, name);
    release();
  }
}

/** `docker cp` as a named step: an archive can be large. */
const copy = (ctx: DockerContext, doing: string, from: string, to: string): Promise<DockerResult> =>
  step(ctx, { doing }, (signal) => ctx.docker.run(['cp', from, to], { signal }));

async function runHelper(ctx: DockerContext, name: string, what: string, doing: string): Promise<void> {
  const ran = await step(ctx, { doing }, (signal) => ctx.docker.run(['start', '-a', name], { signal }));
  if (ran.code !== 0) throw new DockerFailure(`The ${what} failed: ${failureText(ran)}`);
}

const removeHelper = async (ctx: DockerContext, name: string) => void (await ctx.docker.run(['rm', '-f', name]));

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

/**
 * Copies the archive out of the helper to the new file `file`. It is written in a private folder of this run beside
 * it, and moved when it is whole: a failure or a signal removes that folder and nothing else.
 */
async function copyOut(ctx: DockerContext, helper: string, file: string): Promise<void> {
  const folder = mkdtempSync(path.join(path.dirname(file), '.foliwake-backup-'));
  const removeFolder = (): void => rmSync(folder, { recursive: true, force: true });
  const release = onInterrupt(removeFolder);
  try {
    const part = path.join(folder, 'part');
    const copied = await copy(ctx, `Copying the backup to ${file}`, `${helper}:${IN_HELPER}`, part);
    if (copied.code !== 0) throw new DockerFailure(`The backup could not be copied out: ${failureText(copied)}`);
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
  return path.join(instanceDir(env, name), 'backups', `${name}-${stamp}.tar.gz`);
}

/**
 * Writes the backup of the instance's data volume to `out` (default: defaultBackupFile); the file. `image`
 * runs the backup (default: the server's): `docker update` passes the image it switches to, so a fix of
 * the backup itself takes effect before the switch.
 */
export async function backupInstance(
  ctx: DockerContext,
  instance: Instance,
  out?: string,
  image?: HelperImage,
): Promise<string> {
  const file = path.resolve(out ?? defaultBackupFile(ctx.env, instance.name));
  if (existsSync(file)) throw existsAlready(file);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const args = ['data', 'backup', '--data', '/data', '--out', IN_HELPER];
  let outcome = 'No backup was written.';
  const stopped = (): string => outcome;
  await withHelper(ctx, instance, args, { image, stopped }, async (helper) => {
    await runHelper(ctx, helper, 'backup', `Backing up the data of ${instance.name}`);
    await copyOut(ctx, helper, file);
    outcome = `The backup is whole: ${file}.`;
  });
  return file;
}

/** `docker backup [name] [--out FILE]`. */
export async function runBackup(ctx: DockerContext, instance: Instance, out?: string): Promise<number> {
  const file = await backupInstance(ctx, instance, out);
  ctx.out(`Backed up the data of ${instance.name} to ${file} (private: it holds the server's secrets).`);
  ctx.out(`Restore it with \`foliwake docker restore ${instance.name} --from ${file}\` (the instance stopped).`);
  return 0;
}

export interface RestoreRequest {
  from: string;
  /** Delete the volume's current data first (confirmed by the caller). */
  replace: boolean;
}

/** `docker restore [name] --from FILE [--replace]`: the server must be stopped. */
export async function runRestore(ctx: DockerContext, instance: Instance, request: RestoreRequest): Promise<number> {
  const file = path.resolve(request.from);
  if (!existsSync(file)) throw new DockerUsageError(`${file} does not exist.`);
  const running = instance.containers.filter((container) => container.state === 'running');
  if (running.length > 0) {
    throw new DockerUsageError(
      `${instance.name} is running: stop it first (\`foliwake docker stop ${instance.name}\`).`,
    );
  }
  const args = ['data', 'restore', '--data', '/data', '--from', IN_HELPER, ...(request.replace ? ['--replace'] : [])];
  const again = `foliwake docker restore ${instance.name} --from ${file} --replace`;
  let data = 'its data is unchanged';
  const stopped = (): string => `${instance.name} is stopped, as before; ${data}.`;
  // As root: the archive's files get back their owner (the image's user); the helper has no network.
  await withHelper(ctx, instance, args, { user: '0', stopped }, async (helper) => {
    const copied = await copy(ctx, `Copying ${file} into Docker`, file, `${helper}:${IN_HELPER}`);
    if (copied.code !== 0) throw new DockerFailure(`The backup could not be copied in: ${failureText(copied)}`);
    data = `its data may be restored only in part. Before you start it, restore it again: \`${again}\``;
    await runHelper(ctx, helper, 'restore', `Restoring the data of ${instance.name}`);
    data = 'its data is restored';
  });
  ctx.out(
    `Restored ${file} into the data of ${instance.name}. Start it with \`foliwake docker start ${instance.name}\`.`,
  );
  return 0;
}

/** --replace deletes the volume's data: the name typed in a terminal, --yes without one; false: cancelled. */
export async function confirmReplace(ctx: DockerContext, name: string, yes: boolean): Promise<boolean> {
  if (!ctx.interactive) {
    if (!yes) throw new DockerUsageError('Without a terminal, `restore --replace` needs --yes.');
    return true;
  }
  const typed = await askerOf(ctx).text(`Type ${name} to delete its current data and restore the backup`);
  if (typed === name) return true;
  ctx.err('The name did not match; nothing was changed.');
  return false;
}

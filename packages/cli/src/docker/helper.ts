// The helper container of `docker backup` and `docker restore`: it runs the engine's own command on the data volume of
// an instance, or its commands about the encrypted copies in a bucket (remote/engine.ts). It has no labels of the
// instance, and a network only for a bucket. It is removed afterwards, also when a signal ends this process.
import { randomBytes } from 'node:crypto';

import { onInterrupt } from '../files/interrupt.js';
import { type DockerContext, DockerFailure } from './context.js';
import { downloadMissing } from './images.js';
import { type DockerResult, failureText } from './runner.js';
import { step } from './step.js';

/** An image on the engine and the platform to run it for (`''`: the one docker takes itself). */
export interface HelperImage {
  image: string;
  platform: string;
}

export interface HelperRequest {
  /** The instance: the helper's name begins with it. */
  instance: string;
  image: HelperImage;
  /** The data volume, at /data; null: the helper gets none. */
  volume: string | null;
  /** Values of `--mount`. */
  mounts?: readonly string[];
  user?: string;
  /** With a network, to reach a bucket; otherwise it has none. */
  isOnline?: boolean;
  /** `foliwake <args>` in the image. */
  args: readonly string[];
  /** After a signal has ended the work and the helper is gone: puts the rest right; what to say. */
  stopped(): string;
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `-v`: the image's own unnamed volume goes too, where /data is not the instance's; a named volume stays. */
const removal = (name: string): string[] => ['rm', '-f', '-v', name];

/**
 * Removes the helper, running or not, while a signal ends this process. A `docker create` that the signal met can still
 * make the container, so one that is not there is looked for a little longer (`isMade` false).
 */
function removeHelperNow(ctx: DockerContext, name: string, isMade: boolean): void {
  let removed = ctx.docker.runNow(removal(name));
  for (let i = 0; !isMade && removed.stdout.trim() !== name && i < 5; i++) {
    pause(200);
    removed = ctx.docker.runNow(removal(name));
  }
  tellLeft(ctx, name, removed);
}

/** Names a helper that could not be removed: it may hold an archive or settings, with secrets. */
function tellLeft(ctx: DockerContext, name: string, removed: DockerResult): void {
  if (removed.code === 0 || /no such container/i.test(removed.stderr)) return;
  ctx.err(
    `The helper container ${name} is still there and may hold secrets (${failureText(removed)}). Remove it: ` +
      `docker ${removal(name).join(' ')}`,
  );
}

function createOptions(name: string, request: HelperRequest): string[] {
  const { image, volume, mounts = [], user, isOnline = false } = request;
  const options = ['--name', name];
  if (!isOnline) options.push('--network', 'none');
  if (volume !== null) options.push('-v', `${volume}:/data`);
  for (const mount of mounts) options.push('--mount', mount);
  if (image.platform) options.push('--platform', image.platform);
  if (user) options.push('--user', user);
  return options;
}

/** Runs `work` with a helper made by `docker create`; `work` starts it. */
export async function withHelper(
  ctx: DockerContext,
  request: HelperRequest,
  work: (helper: string) => Promise<void>,
): Promise<void> {
  const { image, platform } = request.image;
  await downloadMissing(ctx, [image], platform || undefined);
  const name = `${request.instance}-data-${randomBytes(4).toString('hex')}`;
  const making = new AbortController();
  let isMade = false;
  const release = onInterrupt(() => {
    making.abort();
    removeHelperNow(ctx, name, isMade);
    ctx.err(request.stopped());
  });
  try {
    const create = ['create', ...createOptions(name, request), image, ...request.args];
    const created = await ctx.docker.run(create, { signal: making.signal });
    if (created.code !== 0) throw new DockerFailure(`The helper container could not be made: ${failureText(created)}`);
    isMade = true;
    await work(name);
  } finally {
    if (isMade) tellLeft(ctx, name, await ctx.docker.run(removal(name)));
    release();
  }
}

/** `docker cp` as a named step: an archive can be large. `what` failed, in the words of a sentence. */
export async function copyStep(
  ctx: DockerContext,
  { doing, failed }: { doing: string; failed: string },
  from: string,
  to: string,
): Promise<void> {
  const copied = await step(ctx, { doing }, (signal) => ctx.docker.run(['cp', from, to], { signal }));
  if (copied.code !== 0) throw new DockerFailure(`${failed}: ${failureText(copied)}`);
}

/** Starts the helper and waits for its end; whether it did its work says the exit code. */
export const startHelper = (ctx: DockerContext, name: string, doing: string): Promise<DockerResult> =>
  step(ctx, { doing }, (signal) => ctx.docker.run(['start', '-a', name], { signal }));

/** Starts the helper and waits for its end; throws when it failed. */
export async function runHelper(ctx: DockerContext, name: string, what: string, doing: string): Promise<DockerResult> {
  const ran = await startHelper(ctx, name, doing);
  if (ran.code !== 0) throw new DockerFailure(`The ${what} failed: ${failureText(ran)}`);
  return ran;
}

/**
 * From here on the exit code of `docker run` says that the command in the container did not run to its end: Docker
 * failed (125), it could not be started (126, 127), or a signal ended it (128 and more, such as 137 without memory).
 */
const DID_NOT_RUN = 125;

/**
 * Whether the engine in this image has the command `data <command>` with the flag `flag`. It is asked itself, by its
 * help: a tag or a version would only be a guess.
 */
async function hasCommand(
  ctx: DockerContext,
  { image, platform }: HelperImage,
  command: string,
  flag: string,
): Promise<boolean> {
  const options = ['--rm', '--network', 'none', ...(platform ? ['--platform', platform] : [])];
  const asked = await ctx.docker.run(['run', ...options, image, 'data', command, '--help']);
  if (asked.code >= DID_NOT_RUN) {
    throw new DockerFailure(`The engine of ${image} could not be asked what it can do: ${failureText(asked)}`);
  }
  return asked.code === 0 && asked.stdout.includes(flag);
}

/** Whether it archives and restores a whole instance, and compares one with its buckets: these came together. */
export const knowsInstanceArchives = (ctx: DockerContext, image: HelperImage): Promise<boolean> =>
  hasCommand(ctx, image, 'backup', '--instance');

/** Whether it keeps encrypted copies in a bucket: `backup-send`, `-check`, `-status` and `-fetch` came together. */
export const knowsRemoteCopies = (ctx: DockerContext, image: HelperImage): Promise<boolean> =>
  hasCommand(ctx, image, 'backup-send', '--settings');

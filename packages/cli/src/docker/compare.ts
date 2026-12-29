// `docker compare`: what the state of each site knows against its bucket, by the engine's own `data compare`. It only
// reads. In a running server it runs beside it; otherwise in a container of its own with the instance's settings, which
// have the storage keys. That one is for an instance that was restored, before it is started.
import { randomBytes } from 'node:crypto';

import { onInterrupt } from '../files/interrupt.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { serverEnvironment } from './env-verify.js';
import { type HelperImage, knowsInstanceArchives } from './helper.js';
import { downloadMissing } from './images.js';
import { type ContainerInfo, type Instance, containerOf } from './instance.js';
import { composePlatform } from './platform.js';
import { type DockerResult, failureText, jsonLines, printable } from './runner.js';
import { composeArgs, composeEnv, instanceDir, readEnvFile } from './settings-files.js';
import { step } from './step.js';

const COMPARE = ['data', 'compare'];

/** `shown`: the image as a person knows it. */
async function checkEngine(ctx: DockerContext, name: string, helper: HelperImage, shown: string): Promise<void> {
  if (await knowsInstanceArchives(ctx, helper)) return;
  throw new DockerUsageError(
    `The engine of ${name} (${printable(shown)}) is older and cannot compare its sites with their buckets.`,
  );
}

/** The image that the settings name, downloaded. */
async function imageOfSettings(ctx: DockerContext, name: string): Promise<HelperImage> {
  const image = (await readEnvFile(ctx.env, name))?.values.FOLIWAKE_IMAGE;
  if (!image) {
    throw new DockerUsageError(
      `${name} does not run, and its settings are not on this computer (${instanceDir(ctx.env, name)}): ` +
        'start it first.',
    );
  }
  const platform = composePlatform(ctx, await serverEnvironment(ctx, name));
  await downloadMissing(ctx, [image], platform || undefined);
  return { image, platform };
}

/** Whether the network is there already; when Docker does not say, it is taken for one that is not ours to remove. */
async function hasNetwork(ctx: DockerContext, network: string): Promise<boolean> {
  const listed = await ctx.docker.run(['network', 'ls', '--format', 'json']);
  return listed.code !== 0 || jsonLines<{ Name: string }>(listed.stdout).some(({ Name }) => Name === network);
}

/** A container of the server's service that runs the comparison alone; it publishes no port. */
async function compareStopped(ctx: DockerContext, { name, containers }: Instance): Promise<DockerResult> {
  const own = await imageOfSettings(ctx, name);
  await checkEngine(ctx, name, own, own.image);
  const env = composeEnv(ctx.env);
  const helper = `${name}-data-${randomBytes(4).toString('hex')}`;
  const run = ['run', '--rm', '--no-deps', '-T', '--name', helper, 'foliwake', ...COMPARE];
  const network = `${name}_default`;
  const hadNetwork = await hasNetwork(ctx, network);
  const release = onInterrupt(() => void ctx.docker.runNow(['rm', '-f', helper]));
  try {
    return await step(ctx, { doing: `Comparing the sites of ${name} with their buckets` }, (signal) =>
      ctx.docker.run(composeArgs(ctx.env, name, run), { env, signal }),
    );
  } finally {
    release();
    if (containers.length === 0 && !hadNetwork) await ctx.docker.run(['network', 'rm', network]);
  }
}

async function compareRunning(ctx: DockerContext, name: string, server: ContainerInfo): Promise<DockerResult> {
  const { id, image, imageId, platform } = server;
  await checkEngine(ctx, name, { image: imageId, platform }, image);
  return step(ctx, { doing: `Comparing the sites of ${name} with their buckets` }, (signal) =>
    ctx.docker.run(['exec', id, 'foliwake', ...COMPARE], { signal }),
  );
}

/** `docker compare [name]`: the engine's lines; 1 when something differs or could not be read. */
export async function runCompare(ctx: DockerContext, instance: Instance): Promise<number> {
  const server = containerOf(instance, 'server');
  const compared =
    server?.state === 'running'
      ? await compareRunning(ctx, instance.name, server)
      : await compareStopped(ctx, instance);
  const lines = compared.stdout.trim();
  if (lines !== '') ctx.out(lines);
  if (compared.code === 0) return 0;
  if (lines === '') throw new DockerFailure(`The comparison failed: ${failureText(compared)}`);
  return 1;
}

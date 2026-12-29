// The data volume that a restore makes for an instance that is not here. It carries a mark of this one run: `docker
// volume create` answers the same for a volume that somebody else made a moment before, and only one with the mark is
// ever removed again.
import { randomBytes } from 'node:crypto';

import { onInterrupt } from '../files/interrupt.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { LABEL, dataVolume } from './instance.js';
import { type DockerResult, failureText, jsonLines } from './runner.js';

const MARK = 'dev.foliwake.restore';

const isThere = (listed: DockerResult): boolean => listed.code === 0 && jsonLines(listed.stdout).length > 0;

/** Makes the volume as Compose would, so that it is the instance's from the start. */
async function makeVolume(ctx: DockerContext, name: string, mark: string, marked: readonly string[]): Promise<void> {
  const labels = {
    'com.docker.compose.project': name,
    'com.docker.compose.volume': 'data',
    [LABEL.instance]: name,
    [LABEL.role]: 'data',
    [MARK]: mark,
  };
  const options = Object.entries(labels).flatMap(([label, value]) => ['--label', `${label}=${value}`]);
  const made = await ctx.docker.run(['volume', 'create', ...options, dataVolume(name)]);
  if (made.code !== 0) throw new DockerFailure(`The data volume could not be made: ${failureText(made)}`);
  if (isThere(await ctx.docker.run(marked))) return;
  throw new DockerUsageError(
    `The volume ${dataVolume(name)} came to this Docker engine meanwhile, not from this command. It is left alone, ` +
      'and nothing was restored.',
  );
}

/** Runs `work` with a new data volume of instance `name`, which goes again when this fails or a signal ends it. */
export async function withNewVolume(ctx: DockerContext, name: string, work: () => Promise<void>): Promise<void> {
  const mark = randomBytes(8).toString('hex');
  const marked = ['volume', 'ls', '--filter', `label=${MARK}=${mark}`, '--format', 'json'];
  const removal = ['volume', 'rm', dataVolume(name)];
  const tellLeft = (removed: DockerResult): void => {
    if (removed.code === 0) return;
    ctx.err(`The new volume is still there: \`docker ${removal.join(' ')}\` removes it (${failureText(removed)}).`);
  };
  const release = onInterrupt(() => {
    if (isThere(ctx.docker.runNow(marked))) tellLeft(ctx.docker.runNow(removal));
  });
  try {
    await makeVolume(ctx, name, mark, marked);
    await work();
  } catch (error) {
    if (isThere(await ctx.docker.run(marked))) tellLeft(await ctx.docker.run(removal));
    throw error;
  } finally {
    release();
  }
}

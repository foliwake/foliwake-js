// The private folder of a restore, beside the settings folders: its copy of the archive, and the settings that the
// engine took out of it, until they take their place. The folder is gone when the command ends or a signal ends it.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { onInterrupt } from '../files/interrupt.js';
import { composeOf } from './compose-file.js';
import { type DockerContext, DockerUsageError } from './context.js';
import { type EnvFile, parseEnv, renderEnv } from './env-block.js';
import { checkSettings } from './env-verify.js';
import { instanceDir, instancesRoot, removeInstanceFiles } from './settings-files.js';

/** The files that a backup took along with `--include`, below the settings folder. */
export const includedDir = (env: NodeJS.ProcessEnv, name: string): string =>
  path.join(instanceDir(env, name), 'include');

/** Runs `work` with an empty private folder, which is gone afterwards. */
export async function withStagingFolder<T>(env: NodeJS.ProcessEnv, work: (folder: string) => Promise<T>): Promise<T> {
  mkdirSync(instancesRoot(env), { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(path.join(instancesRoot(env), '.restore-'));
  const remove = (): void => rmSync(folder, { recursive: true, force: true });
  const release = onInterrupt(remove);
  try {
    return await work(folder);
  } finally {
    remove();
    release();
  }
}

/** The settings of the archive as this CLI reads them; a block that was edited by hand is refused. */
function readSettings(file: string): EnvFile {
  try {
    return parseEnv(readFileSync(file, 'utf8'), 'the .env in the backup');
  } catch (error) {
    if (!(error instanceof DockerUsageError)) throw error;
    throw new DockerUsageError(
      `The settings in the backup cannot be used: ${error.message}\nNothing was restored. To save the data: install ` +
        'the instance, stop it, then restore with --replace.',
    );
  }
}

/**
 * Makes the staged settings ready for the first start: .env names the image `exact`, and compose.yaml is made again
 * from the template, as every update does, so that nothing but what this CLI starts comes from an archive. What cannot
 * be read or written fails the restore. Returns the image that .env named before, such as a tag that moves.
 */
export async function prepareSettings(
  ctx: DockerContext,
  name: string,
  staged: string,
  exact: string,
): Promise<string | null> {
  const file = path.join(staged, '.env');
  const env = readSettings(file);
  const before = env.values.FOLIWAKE_IMAGE ?? null;
  env.values.FOLIWAKE_IMAGE = exact;
  const compose = await composeOf(name, env.values, ctx.cliVersion);
  await checkSettings(ctx, name, { compose, env });
  writeFileSync(file, renderEnv(env), { mode: 0o600 });
  writeFileSync(path.join(staged, 'compose.yaml'), compose, { mode: 0o600 });
  return before;
}

/** Moves the staged settings into the settings folder, which has none: all of them, or none. */
export async function placeSettings(env: NodeJS.ProcessEnv, name: string, staged: string): Promise<void> {
  const dir = instanceDir(env, name);
  // The copy out of the container may have changed the modes.
  chmodSync(staged, 0o700);
  chmodSync(path.join(staged, '.env'), 0o600);
  if (!existsSync(dir)) return renameSync(staged, dir);
  // The folder has the backups of an instance that was removed.
  try {
    for (const entry of readdirSync(staged)) renameSync(path.join(staged, entry), path.join(dir, entry));
  } catch (error) {
    await removeInstanceFiles(env, name);
    throw error;
  }
}

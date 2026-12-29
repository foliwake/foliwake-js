// The settings of an archive on their way to the settings folder of an instance: the engine's restore puts them into
// its helper container, they are copied from there into a private folder of this run beside the settings folders, and
// take their place when all else is done.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

import { onInterrupt } from '../files/interrupt.js';
import { type DockerContext, DockerUsageError } from './context.js';
import { hasSettings, instanceDir, instancesRoot, replaceInstanceFiles } from './settings-files.js';

/** The files that a backup took along with `--include`, below the settings folder. */
const INCLUDED = 'include';

export const includedDir = (env: NodeJS.ProcessEnv, name: string): string =>
  path.join(instanceDir(env, name), INCLUDED);

/** Whether something of an instance's settings is there that those of an archive could meet. */
export const isSettingsPlaceTaken = (env: NodeJS.ProcessEnv, name: string): boolean =>
  hasSettings(env, name) || existsSync(includedDir(env, name));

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

/** The included files in the staging folder, relative to it. */
function includedIn(staging: string): string[] {
  const root = path.join(staging, INCLUDED);
  if (!existsSync(root)) return [];
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile());
  return files.map((entry) => path.relative(staging, path.join(entry.parentPath, entry.name)));
}

const isSame = (one: string, two: string): boolean => {
  try {
    return readFileSync(one).equals(readFileSync(two));
  } catch {
    return false;
  }
};

/** Refuses when an included file would take the place of another one. Settings are asked for by a flag, these are not. */
export function checkIncluded(ctx: DockerContext, name: string, staging: string): void {
  const dir = instanceDir(ctx.env, name);
  const isTaken = (file: string) =>
    existsSync(path.join(dir, file)) && !isSame(path.join(staging, file), path.join(dir, file));
  const taken = includedIn(staging).find(isTaken);
  if (taken === undefined) return;
  throw new DockerUsageError(
    `${path.join(dir, taken)} is there already with other content; the backup has a file for this place. ` +
      `Nothing was changed. Move ${path.join(dir, INCLUDED)} away and run the restore again.`,
  );
}

/** Moves the staged settings into the settings folder of the instance; what they replace is gone. */
export function placeSettings(ctx: DockerContext, name: string, staging: string): void {
  const dir = instanceDir(ctx.env, name);
  chmodSync(staging, 0o700); // the copy out of the container may have changed it
  if (!existsSync(dir)) return renameSync(staging, dir);
  for (const file of includedIn(staging)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true, mode: 0o700 });
    renameSync(path.join(staging, file), path.join(dir, file));
  }
  const textOf = (file: string): string => readFileSync(path.join(staging, file), 'utf8');
  replaceInstanceFiles(ctx.env, name, { env: textOf('.env'), compose: textOf('compose.yaml') });
}

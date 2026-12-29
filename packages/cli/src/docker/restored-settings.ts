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
import { parseEnv, renderEnv } from './env-block.js';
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

/** What the .env of a restored instance says of its image. */
export interface RestoredImage {
  /** As the backup had it, such as a tag that moves; null: it could not be read. */
  before: string | null;
  /** Whether it now names the exact image. */
  isPinned: boolean;
}

/** Makes the staged .env name the exact image of the backup. A block edited by hand is left as it is. */
export function pinImage(staged: string, exact: string | null): RestoredImage {
  const file = path.join(staged, '.env');
  try {
    const settings = parseEnv(readFileSync(file, 'utf8'), file);
    const before = settings.values.FOLIWAKE_IMAGE ?? null;
    if (exact === null) return { before, isPinned: false };
    settings.values.FOLIWAKE_IMAGE = exact;
    writeFileSync(file, renderEnv(settings), { mode: 0o600 });
    return { before, isPinned: true };
  } catch {
    return { before: null, isPinned: false };
  }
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

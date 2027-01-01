// What this computer knows of an instance's copies: the engine's `backup-state.json`. The helper that writes it is gone
// afterwards, so the file goes into it before and comes back after. It lies in a folder named after the bucket and the
// name in it: a state belongs to one place, and settings that change begin a new one.
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';

import type { DockerContext } from '../context.js';
import { failureText } from '../runner.js';
import { backupStateDir } from '../settings-files.js';
import { type BackupEnv, placeId } from './backup-env.js';
import type { CopiedIn } from './engine.js';

const STATE_FILE = 'backup-state.json';
/** The folder that the engine gets with `--state`: it is in every image. */
export const STATE_IN_HELPER = '/tmp';
const FILE_IN_HELPER = `${STATE_IN_HELPER}/${STATE_FILE}`;

const stateFile = (ctx: DockerContext, name: string, { values }: BackupEnv): string =>
  path.join(backupStateDir(ctx.env, name), placeId(values), STATE_FILE);

/** The state for a helper; nothing when there is none yet. */
export function stateIn(ctx: DockerContext, name: string, settings: BackupEnv): CopiedIn[] {
  const from = stateFile(ctx, name, settings);
  return existsSync(from) ? [{ from, to: FILE_IN_HELPER }] : [];
}

/** Removes a half file; where even its folder is wrong, there is none. */
function removePart(part: string): void {
  try {
    rmSync(part, { force: true });
  } catch {
    // What went wrong is told by whoever wrote it.
  }
}

/** Takes the state out of the helper; what went wrong, or null. It never throws: the copy itself matters more. */
export async function takeState(
  ctx: DockerContext,
  name: string,
  settings: BackupEnv,
  helper: string,
): Promise<string | null> {
  const file = stateFile(ctx, name, settings);
  const part = `${file}.part`;
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const copied = await ctx.docker.run(['cp', `${helper}:${FILE_IN_HELPER}`, part]);
    if (copied.code !== 0) return failureText(copied);
    chmodSync(part, 0o600);
    renameSync(part, file);
    return null;
  } catch (error) {
    return (error as Error).message;
  } finally {
    removePart(part);
  }
}

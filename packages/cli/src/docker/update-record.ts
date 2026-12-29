// What `docker update` writes down before it changes the image, in the settings folder of the instance: which image
// ran, and how to go back to it. It goes when the update is done, with the caches refreshed. When it is still there, an
// update was stopped or failed after that point, and the next one finishes what is left of it.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { type Instance, containerOf } from './instance.js';
import { instanceDir } from './settings-files.js';

export interface UpdateRecord {
  /** The server's image before the update: its name, its id, and the platform where the id stands for several. */
  from: { image: string; imageId: string; platform: string };
  /** The name to go back by: a digest of a registry, or the id of a local build. */
  previous: string;
}

const fileOf = (env: NodeJS.ProcessEnv, name: string): string => path.join(instanceDir(env, name), '.update.json');

export function writeUpdateRecord(env: NodeJS.ProcessEnv, name: string, record: UpdateRecord): void {
  const file = fileOf(env, name);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export const removeUpdateRecord = (env: NodeJS.ProcessEnv, name: string): void =>
  rmSync(fileOf(env, name), { force: true });

function readUpdateRecord(env: NodeJS.ProcessEnv, name: string): UpdateRecord | null {
  try {
    return JSON.parse(readFileSync(fileOf(env, name), 'utf8')) as UpdateRecord;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Whether the server still is the one from before the update: nothing was switched. */
function isUnchanged(instance: Instance, { from }: UpdateRecord): boolean {
  const server = containerOf(instance, 'server');
  return server?.imageId === from.imageId && server.platform === from.platform;
}

/** The update that was stopped after it had switched the image; null: there is none. */
export function interruptedUpdate(env: NodeJS.ProcessEnv, instance: Instance): UpdateRecord | null {
  const record = readUpdateRecord(env, instance.name);
  if (record === null || !isUnchanged(instance, record)) return record;
  removeUpdateRecord(env, instance.name);
  return null;
}

// What `docker update` writes down before it changes the image, in the settings folder of the instance: the image it
// leaves, the one it goes to, and when. It goes when a server of one of the two was healthy and the caches are
// refreshed. When it is still there, an update was stopped or failed, and the next one settles that first.
//
// It is only believed when the server that is there now is one of the two. Any other record is moved aside, by name.
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { DockerContext } from './context.js';
import { type ContainerInfo, type Instance, containerOf } from './instance.js';
import { isSamePlatform } from './platform.js';
import { instanceDir } from './settings-files.js';

const VERSION = 1;

export interface RecordedImage {
  /** As it was named, such as a tag that may have moved since. */
  image: string;
  imageId: string;
  /** Where one id stands for several platforms; `''`: the id says it. */
  platform: string;
  /** The name that cannot move: a digest of a registry, or the id of a local build. */
  exact: string;
}

export interface UpdateRecord {
  version: typeof VERSION;
  instance: string;
  startedAt: string;
  from: RecordedImage;
  to: RecordedImage;
  /** The operator asked to go back to `from`. */
  isGoingBack: boolean;
}

/** An update that was stopped, and which of its two images the server has. */
export interface Interrupted {
  record: UpdateRecord;
  runs: 'from' | 'to';
}

const fileOf = (env: NodeJS.ProcessEnv, name: string): string => path.join(instanceDir(env, name), '.update.json');

export function writeUpdateRecord(env: NodeJS.ProcessEnv, record: Omit<UpdateRecord, 'version'>): void {
  const file = fileOf(env, record.instance);
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ version: VERSION, ...record })}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export const removeUpdateRecord = (env: NodeJS.ProcessEnv, name: string): void =>
  rmSync(fileOf(env, name), { force: true });

function isImage(value: unknown): value is RecordedImage {
  if (typeof value !== 'object' || value === null) return false;
  const { image, imageId, platform, exact } = value as Record<string, unknown>;
  return (
    [image, imageId, exact].every((name) => typeof name === 'string' && name !== '') && typeof platform === 'string'
  );
}

function parseRecord(text: string, name: string): UpdateRecord | null {
  let value: Partial<UpdateRecord> | null;
  try {
    value = JSON.parse(text) as Partial<UpdateRecord> | null;
  } catch {
    return null;
  }
  const isOurs = value?.version === VERSION && value.instance === name && typeof value.startedAt === 'string';
  const isWhole = isOurs && typeof value?.isGoingBack === 'boolean' && isImage(value.from) && isImage(value.to);
  return isWhole ? (value as UpdateRecord) : null;
}

export const isImageOf = (
  { imageId, platform }: Pick<ContainerInfo, 'imageId' | 'platform'>,
  recorded: RecordedImage,
): boolean => imageId === recorded.imageId && isSamePlatform(platform, recorded.platform);

function sideOf(server: ContainerInfo | undefined, { from, to }: UpdateRecord): Interrupted['runs'] | null {
  if (!server) return null;
  if (isImageOf(server, to)) return 'to';
  return isImageOf(server, from) ? 'from' : null;
}

function moveAside(ctx: DockerContext, file: string): void {
  const aside = file.replace(/\.json$/, `.unused-${randomBytes(4).toString('hex')}.json`);
  renameSync(file, aside);
  ctx.err(
    `The record of an earlier update, ${file}, does not fit the server that is there now. It is not used, and is ` +
      `moved to ${aside}.`,
  );
}

/** The update that was stopped; null: there is none, or it had not switched the server yet. */
export function interruptedUpdate(ctx: DockerContext, instance: Instance): Interrupted | null {
  const file = fileOf(ctx.env, instance.name);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const record = parseRecord(text, instance.name);
  const runs = record && sideOf(containerOf(instance, 'server'), record);
  if (!record || !runs) {
    moveAside(ctx, file);
    return null;
  }
  if (runs === 'to' || record.isGoingBack) return { record, runs };
  removeUpdateRecord(ctx.env, instance.name);
  return null;
}

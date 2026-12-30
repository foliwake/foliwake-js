// `docker backup-status`, and the line of `docker status`: is there a good copy, and is it new enough? The engine says
// it, from the state on this computer or from the bucket itself.
import { existsSync } from 'node:fs';

import { ownImage } from '../backup.js';
import { type DockerContext, DockerFailure } from '../context.js';
import { type HelperImage, knowsRemoteCopies } from '../helper.js';
import { imageFacts } from '../images.js';
import type { Instance } from '../instance.js';
import { backupEnvFile } from '../settings-files.js';
import { type BackupEnv, readBackupEnv } from './backup-env.js';
import {
  type EngineAnswer,
  type Said,
  SETTINGS_IN_HELPER,
  askEngine,
  isObject,
  requireRemoteCopies,
  tellWarnings,
} from './engine.js';
import { HOW_TO_UPDATE, requireBackupEnv } from './send.js';
import { STATE_IN_HELPER, stateIn } from './state.js';

export interface CopyStatus {
  /** `gone`: the bucket does not have it any more; `future`: its time is not yet. */
  verdict: 'good' | 'none' | 'old' | 'future' | 'gone';
  from: 'bucket' | 'state';
  maxAgeHours: number;
  /** The hours since its archive was made. */
  ageHours: number | null;
  /** The last good copy. */
  readBack: { object: string; bytes: number; madeAt: string } | null;
}

export interface StatusRequest {
  /** Ask the bucket, not the state on this computer. */
  bucket?: boolean;
  maxAgeHours?: number;
}

const VERDICTS: readonly unknown[] = ['good', 'none', 'old', 'future', 'gone'];

function isGoodCopy(value: unknown): boolean {
  if (!isObject(value)) return false;
  return typeof value.object === 'string' && typeof value.bytes === 'number' && typeof value.madeAt === 'string';
}

/** The engine exits 1 with an answer too: exactly when the verdict is not `good`. */
function isStatusAnswer({ verdict, from, maxAgeHours, ageHours, readBack }: Said, code: number): boolean {
  if (!VERDICTS.includes(verdict) || code !== (verdict === 'good' ? 0 : 1)) return false;
  if (!(from === 'bucket' || from === 'state') || typeof maxAgeHours !== 'number') return false;
  return verdict === 'none' ? readBack === null : isGoodCopy(readBack) && typeof ageHours === 'number';
}

function askStatus(
  ctx: DockerContext,
  { name }: Instance,
  settings: BackupEnv,
  image: HelperImage,
  { bucket = false, maxAgeHours }: StatusRequest,
): Promise<EngineAnswer<CopyStatus>> {
  const place = bucket ? ['--settings', SETTINGS_IN_HELPER] : ['--state', STATE_IN_HELPER];
  const age = maxAgeHours === undefined ? [] : ['--max-age', String(maxAgeHours)];
  const request = {
    instance: name,
    image,
    isOnline: bucket,
    args: ['backup-status', ...place, ...age],
    files: bucket ? [{ from: settings.file, to: SETTINGS_IN_HELPER }] : stateIn(ctx, name, settings),
    stopped: () => 'Nothing was changed.',
  };
  const doing = bucket ? 'Asking the bucket for the last good copy' : 'Looking for the last good copy';
  return askEngine<CopyStatus>(ctx, request, { doing, accepts: isStatusAnswer });
}

/** The status in one line. */
export function statusText({ verdict, from, maxAgeHours, ageHours, readBack }: CopyStatus): string {
  if (readBack === null) {
    return `NO GOOD COPY: ${from === 'bucket' ? 'the bucket' : 'this computer'} knows of none that was read back`;
  }
  const { object, bytes, madeAt } = readBack;
  const about = `${ageHours} hours old (${object}, ${bytes} bytes)`;
  if (verdict === 'good') return `good, ${about}`;
  if (verdict === 'old') return `TOO OLD: the last good copy is ${about}; the limit is ${maxAgeHours} hours`;
  if (verdict === 'gone') return `GONE: the bucket does not have the last good copy as it was sent; it was ${about}`;
  return `WRONG CLOCK: the last good copy is of a time that is not yet (${madeAt}, ${object})`;
}

/** `docker backup-status [name]`; the exit code is 0 only for a good copy that is new enough. */
export async function backupStatus(
  ctx: DockerContext,
  instance: Instance,
  request: StatusRequest = {},
): Promise<CopyStatus> {
  const settings = requireBackupEnv(ctx, instance.name);
  const image = await ownImage(ctx, instance);
  await requireRemoteCopies(ctx, image, HOW_TO_UPDATE(instance.name));
  const { answer, problem, warnings } = await askStatus(ctx, instance, settings, image, request);
  if (answer !== null) return answer;
  tellWarnings(ctx, warnings);
  throw new DockerFailure(`The state of the copies of ${instance.name} is not known: ${problem}`);
}

async function lineOf(ctx: DockerContext, instance: Instance): Promise<string> {
  const settings = readBackupEnv(backupEnvFile(ctx.env, instance.name));
  const image = await ownImage(ctx, instance);
  // A look at an instance downloads nothing.
  if (!(await imageFacts(ctx, image.image, image.platform))) return `not known (${image.image} is not here)`;
  const { answer, problem } = await askStatus(ctx, instance, settings, image, {});
  if (answer !== null) return statusText(answer);
  if (await knowsRemoteCopies(ctx, image)) return `not known (${problem})`;
  return `not known (the engine of ${image.image} is older; ${HOW_TO_UPDATE(instance.name)})`;
}

/** The line about the copies in `docker status`; null: none are set up. It never fails the command. */
export async function copiesLine(ctx: DockerContext, instance: Instance): Promise<string | null> {
  if (!existsSync(backupEnvFile(ctx.env, instance.name))) return null;
  try {
    return await lineOf(ctx, instance);
  } catch (error) {
    return `not known (${(error as Error).message})`;
  }
}

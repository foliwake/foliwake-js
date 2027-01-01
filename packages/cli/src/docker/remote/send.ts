// `docker backup --to-remote`: the archive of a whole instance, then its encrypted copy in the bucket of `backup.env`.
// Exit code 0 means one thing, for a timer: a new copy was uploaded, read back and recorded.
import { existsSync } from 'node:fs';

import { backupInstance, ownImage } from '../backup.js';
import { type DockerContext, DockerFailure, DockerUsageError } from '../context.js';
import { copyStep } from '../helper.js';
import type { Instance } from '../instance.js';
import { backupEnvFile, backupsDir } from '../settings-files.js';
import { type BackupEnv, readBackupEnv } from './backup-env.js';
import { type Said, SETTINGS_IN_HELPER, askEngine, isObject, requireRemoteCopies, tellWarnings } from './engine.js';
import { deleteOlder, noteArchive, noteSent, uncertain } from './local-archives.js';
import { STATE_IN_HELPER, stateIn, takeState } from './state.js';
import { COMMAND } from '../../settings.js';

export const HOW_TO_UPDATE = (name: string): string => `\`${COMMAND} docker update ${name}\` brings a newer one`;

/** The settings of the bucket of an instance; refused when it has none. */
export function requireBackupEnv(ctx: DockerContext, name: string): BackupEnv {
  const file = backupEnvFile(ctx.env, name);
  if (existsSync(file)) return readBackupEnv(file);
  throw new DockerUsageError(
    `The encrypted copies of ${name} are not set up on this computer (there is no ${file}). ` +
      `\`${COMMAND} docker backup-setup ${name}\` does it.`,
  );
}

interface CopyInBucket {
  object: string;
  bytes: number;
}

interface SendAnswer {
  copy: CopyInBucket;
  monthly: CopyInBucket | null;
}

const isCopy = (value: unknown): boolean =>
  isObject(value) && typeof value.object === 'string' && typeof value.bytes === 'number';

const isSendAnswer = ({ copy, monthly }: Said, code: number): boolean =>
  code === 0 && isCopy(copy) && (monthly === null || isCopy(monthly));

const ARCHIVE_IN_HELPER = '/tmp/foliwake-instance.tar.gz';

/** Sends the archive. Every problem that the engine tells is a failure, also when a copy is good. */
async function sendArchive(
  ctx: DockerContext,
  instance: Instance,
  settings: BackupEnv,
  archive: string,
): Promise<SendAnswer> {
  const { name } = instance;
  const where = ['--from', ARCHIVE_IN_HELPER, '--settings', SETTINGS_IN_HELPER, '--state', STATE_IN_HELPER];
  const request = {
    instance: name,
    image: await ownImage(ctx, instance),
    isOnline: true,
    args: ['backup-send', ...where],
    files: [{ from: settings.file, to: SETTINGS_IN_HELPER }, ...stateIn(ctx, name, settings)],
    stopped: () => `Whether the bucket has a new copy tells \`${COMMAND} docker backup-status ${name} --bucket\`.`,
  };
  let stateProblem: string | null = null;
  const { answer, problem, warnings } = await askEngine<SendAnswer>(ctx, request, {
    doing: `Encrypting the backup of ${name}, sending it and reading it back`,
    accepts: isSendAnswer,
    before: (helper) => {
      const words = { doing: `Copying ${archive} into Docker`, failed: 'The archive could not be copied in' };
      return copyStep(ctx, words, archive, `${helper}:${ARCHIVE_IN_HELPER}`);
    },
    after: async (helper) => void (stateProblem = await takeState(ctx, name, settings, helper)),
  });
  tellWarnings(ctx, warnings);
  if (answer === null) throw new DockerFailure(String(problem).replaceAll(ARCHIVE_IN_HELPER, archive));
  if (stateProblem === null) return answer;
  throw new DockerFailure(
    `${answer.copy.object} is a good copy, it was read back; but it could not be recorded on this computer: ` +
      stateProblem,
  );
}

/** The copy matters more than the list of what may be deleted later: the archive then only stays. */
function noteLocal(ctx: DockerContext, name: string, file: string, note: typeof noteArchive): void {
  try {
    note(ctx.env, name, file);
  } catch (error) {
    ctx.err(`Warning: --keep-local will not count ${file}: ${(error as Error).message}`);
  }
}

function dropOlder(ctx: DockerContext, name: string, keep: number): void {
  try {
    const deleted = deleteOlder(ctx.env, name, keep);
    if (deleted.length > 0) ctx.out(`Deleted older archives on this computer: ${deleted.join(', ')}.`);
  } catch (error) {
    ctx.err(`Warning: older archives on this computer could not be deleted: ${(error as Error).message}`);
  }
}

/** Says what stays here for good after runs that failed: their copy may be good all the same, or not be there. */
function tellUncertain(ctx: DockerContext, name: string): void {
  const { count, bytes } = uncertain(ctx.env, name);
  if (count === 0) return;
  const what = count === 1 ? '1 archive' : `${count} archives`;
  const size = bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
  ctx.err(
    `Warning: ${what} on this computer (${size} in ${backupsDir(ctx.env, name)}) may have no good copy in the ` +
      'bucket: the run that made each did not end well. --keep-local never deletes such an archive; do it yourself ' +
      'when you need it no more.',
  );
}

export interface RemoteBackupRequest {
  out?: string;
  include?: readonly string[];
  /** How many archives of this command with a verified copy stay on this computer; absent: all. */
  keepLocal?: number;
}

/** `docker backup [name] --to-remote [--keep-local N]`, under the lock of the instance. */
export async function runRemoteBackup(
  ctx: DockerContext,
  instance: Instance,
  { out, include, keepLocal }: RemoteBackupRequest = {},
): Promise<number> {
  const { name } = instance;
  const settings = requireBackupEnv(ctx, name);
  await requireRemoteCopies(ctx, await ownImage(ctx, instance), HOW_TO_UPDATE(name));
  const { file } = await backupInstance(ctx, instance, { out, include, mustBeWhole: true });
  ctx.out(`Backed up ${name} to ${file} (private: it holds the server's secrets).`);
  if (out === undefined) noteLocal(ctx, name, file, noteArchive);
  const { copy, monthly } = await sendArchive(ctx, instance, settings, file).catch((error: unknown) => {
    tellUncertain(ctx, name);
    throw error;
  });
  if (out === undefined) noteLocal(ctx, name, file, noteSent);
  ctx.out(`Its encrypted copy is in the bucket and was read back: ${copy.object} (${copy.bytes} bytes).`);
  if (monthly) ctx.out(`So is the copy of this month: ${monthly.object}.`);
  if (keepLocal !== undefined) dropOlder(ctx, name, keepLocal);
  tellUncertain(ctx, name);
  return 0;
}

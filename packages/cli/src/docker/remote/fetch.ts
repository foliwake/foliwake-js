// `docker restore --from-remote`: a copy from the bucket, decrypted, as the archive of a restore. It needs `backup.env`
// and the file of one private key, nothing else of the lost computer. That file is mounted read-only into the helper,
// where only the engine's `age` reads it: this process never opens it, and nothing copies it. The decrypted archive
// lies in the private folder of the restore and is gone with it.
import { chmodSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { readArchiveHead } from '../archive-head.js';
import { checkRoom } from '../backup.js';
import { DEFAULT_IMAGE } from '../compose-file.js';
import { type DockerContext, DockerFailure, DockerUsageError } from '../context.js';
import { copyStep } from '../helper.js';
import { ownPlatform } from '../images.js';
import { checkEngineIsHere, mountOf } from '../mounts.js';
import { type Archive, type RestoreRequest, checkBeforeFetch } from '../restore.js';
import { withStagingFolder } from '../restored-settings.js';
import { shellWord } from '../shell-word.js';
import { type BackupEnv, readBackupEnv } from './backup-env.js';
import { type Said, SETTINGS_IN_HELPER, askEngine, requireRemoteCopies, tellWarnings } from './engine.js';
import { COMMAND } from '../../settings.js';

const KEY_IN_HELPER = '/tmp/foliwake-private-key';
const ARCHIVE_IN_HELPER = '/tmp/foliwake-fetched.tar.gz';

export interface FetchRequest {
  /** `backup.env`. */
  settings: string;
  /** The file of the private key. */
  identity: string;
  /** Its name in the bucket; absent, or `latest`: the last good copy. */
  copy?: string;
  /** The image whose engine fetches. */
  image?: string;
}

function identityFile(given: string): string {
  const file = path.resolve(given);
  if (statSync(file, { throwIfNoEntry: false })?.isFile()) return realpathSync(file);
  throw new DockerUsageError(`--identity ${given}: there is no such file. It names the file of the private key.`);
}

/** The engine's word for the choice that it makes itself: whoever says it has named no copy. */
const LATEST = 'latest';

/** The flags that fetch this very copy again, also when a newer one came meanwhile. */
function flagsOf({ settings, identity }: FetchRequest, object: string): string {
  const files = `--from-remote ${shellWord(path.resolve(settings))} --identity ${shellWord(path.resolve(identity))}`;
  return `${files} --copy ${shellWord(object)}`;
}

interface FetchAnswer {
  object: string;
  /** The bucket records it as a copy that was read back; null: nothing is recorded of it. */
  isAsRecorded: true | null;
}

const isFetchAnswer = ({ object, isDecrypted, isAsRecorded }: Said, code: number): boolean =>
  code === 0 && typeof object === 'string' && isDecrypted === true && (isAsRecorded === true || isAsRecorded === null);

/**
 * Without a record of a good copy the engine takes the newest one by its name. A person hears that before anything is
 * asked or replaced; where nobody is asked, present data is not replaced by it.
 */
function checkRecorded(ctx: DockerContext, { object, isAsRecorded }: FetchAnswer, request: RemoteRestore): void {
  const isNamed = request.copy !== undefined && request.copy !== LATEST;
  if (isNamed || isAsRecorded) return;
  const what = `The bucket has no record of a good copy. This is the newest one by its name: ${object}`;
  if (request.replace && request.yes) {
    throw new DockerUsageError(
      `${what}. Nothing was replaced. To put it in the place of the present data all the same: --copy ` +
        `${shellWord(object)}.`,
    );
  }
  ctx.err(`Warning: ${what}. Nobody knows whether it was ever read back.`);
}

/** Fetches the copy into `file`. */
async function fetchInto(
  ctx: DockerContext,
  file: string,
  settings: BackupEnv,
  { identity, copy = LATEST, image = DEFAULT_IMAGE }: FetchRequest,
): Promise<FetchAnswer> {
  const source = identityFile(identity);
  await checkEngineIsHere(ctx, '--identity');
  const helperImage = { image, platform: ownPlatform(ctx) };
  const newer = `\`docker pull ${DEFAULT_IMAGE}\` brings a newer one, or name one with --image`;
  await requireRemoteCopies(ctx, helperImage, newer);
  const where = ['--settings', SETTINGS_IN_HELPER, '--out', ARCHIVE_IN_HELPER, '--identity', KEY_IN_HELPER];
  const request = {
    instance: 'foliwake-fetch',
    image: helperImage,
    isOnline: true,
    mounts: [mountOf({ source, target: KEY_IN_HELPER })],
    args: ['backup-fetch', copy, ...where],
    files: [{ from: settings.file, to: SETTINGS_IN_HELPER }],
    stopped: () => 'The copy was not fetched, and nothing was restored.',
  };
  const { answer, problem, warnings } = await askEngine<FetchAnswer>(ctx, request, {
    doing: 'Fetching the copy from the bucket and decrypting it',
    accepts: isFetchAnswer,
    after: async (helper, hasAnswer) => {
      if (!hasAnswer) return;
      await checkRoom(ctx, helper, path.dirname(file), 'make room there first');
      const words = { doing: 'Copying the decrypted backup out', failed: 'The backup could not be copied out' };
      await copyStep(ctx, words, `${helper}:${ARCHIVE_IN_HELPER}`, file);
      chmodSync(file, 0o600);
    },
  });
  tellWarnings(ctx, warnings);
  if (answer !== null) return answer;
  throw new DockerFailure(`${String(problem).replaceAll(KEY_IN_HELPER, source)}\nNothing was restored.`);
}

/** What must not stay on a server, and what it may not have yet. */
function tellAfter(ctx: DockerContext, { identity }: FetchRequest): void {
  ctx.out(`If the server is to run on this computer, take the private key away from it: ${path.resolve(identity)}.`);
  ctx.out(`Its new copies go to the bucket again after \`${COMMAND} docker backup-setup\`.`);
}

type RemoteRestore = FetchRequest & RestoreRequest;

/** Runs `restore` with the copy as the archive of a restore; it is gone afterwards. */
export async function withFetchedArchive(
  ctx: DockerContext,
  name: string | undefined,
  request: RemoteRestore,
  restore: (archive: Archive) => Promise<number>,
): Promise<number> {
  const settings = readBackupEnv(path.resolve(request.settings));
  await checkBeforeFetch(ctx, name, request);
  return withStagingFolder(ctx.env, async (folder) => {
    const copy = path.join(folder, 'archive.tar.gz');
    const fetched = await fetchInto(ctx, copy, settings, request);
    checkRecorded(ctx, fetched, request);
    const { object } = fetched;
    const head = await readArchiveHead(copy);
    const code = await restore({ file: object, again: flagsOf(request, object), copy, folder, head });
    if (code === 0) tellAfter(ctx, request);
    return code;
  });
}

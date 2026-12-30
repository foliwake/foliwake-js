// The bytes of a file on their way to the media catalog: the uploads of the files API, in the section for the catalog,
// where a large file goes in parts and is resumed. A server older than that section takes pictures only, each whole.
import type { CoreInput } from '@foliwake/core-contract';

import { waitForCheck } from '../files/acceptance.js';
import { isOlderEngineAnswer } from '../files/ensure-blobs.js';
import { type BlobId, checkBlobs } from '../files/files-api.js';
import { type FilesClient, call, filesUrl, forCatalog, unexpectedAnswer } from '../files/files-http.js';
import {
  type LocalFile,
  type ObjectAnswer,
  type Tally,
  batchUpload,
  countedPut,
  uploadFile,
  wholeFile,
} from '../files/upload.js';
import { type ItemFormat, kindOf } from './item-kinds.js';
import { codeOf } from './requests.js';

/** A file as an item shows it, wherever its bytes are. */
export type StoredItemFile = BlobId & ItemFormat;

/** A file on this computer as an item shows it. */
export type ItemFile = LocalFile & ItemFormat;

/** The file as a change of the catalog names it. */
export function namedFile({ sha256, bytes, ext, original }: StoredItemFile): CoreInput<'media.create'>['file'] {
  return { sha256, bytes, ext, ...(original === undefined ? {} : { original }) };
}

/** The server is older than the uploads for the media catalog. */
export class NoCatalogFiles extends Error {
  constructor({ origin }: FilesClient) {
    super(
      `${origin} takes only pictures into its media catalog: its Foliwake engine is older than this command. ` +
        'Update the server.',
    );
  }
}

const isPicture = (file: ItemFormat): boolean => kindOf(file) === 'image';

/** What an older server says of a file that is no picture: that it takes none, or that it does not know a field. */
const OLDER_REFUSALS: ReadonlySet<string | null> = new Set(['MEDIA_KIND_UNSUPPORTED', 'INVALID_INPUT']);

/** Throws NoCatalogFiles when the catalog refused the file only since the server is older than such files. */
export async function requireCatalogFiles(files: FilesClient, file: StoredItemFile, refusal: unknown): Promise<void> {
  if (isPicture(file) || !OLDER_REFUSALS.has(codeOf(refusal))) return;
  const older = await checkBlobs(forCatalog(files), [file]).then(() => false, isOlderEngineAnswer);
  if (older) throw new NoCatalogFiles(files);
}

/** The largest original of a picture that any server takes. */
const PICTURE_MAX_BYTES = 64 * 1024 * 1024;

/** The one way an older server takes a picture: whole, among the files of sources. */
async function sendWhole(files: FilesClient, file: ItemFile, tally: Tally): Promise<void> {
  const { path, sha256, bytes: total, ext } = file;
  if (total > PICTURE_MAX_BYTES) throw new Error(`${path} is too large: a picture has at most 64 MiB.`);
  const onProgress = (done: number) => files.onTransfer?.({ state: 'sending', file: path, done, total });
  const url = `${filesUrl(files)}/${sha256}.${ext}`;
  const bytes = await wholeFile(file);
  const answer = await countedPut({ tally, bytes, onProgress }, (outgoing) => call(files, url, outgoing));
  if (answer.status !== 'present') throw unexpectedAnswer(200, 'without saying the picture is stored');
  await file.held.confirm(sha256);
}

/**
 * Has the server store and accept the file, which still has those bytes then. What the server has already is not sent
 * again; `tally` counts what was sent.
 */
export async function sendItemFile(files: FilesClient, file: ItemFile, tally: Tally): Promise<void> {
  try {
    await uploadFile(forCatalog(files), file, { tally });
  } catch (error) {
    if (!isOlderEngineAnswer(error)) throw error;
    if (!isPicture(file)) throw new NoCatalogFiles(files);
    await sendWhole(files, file, tally);
  }
}

/** The first question of an upload; null: the server is older than the uploads for the catalog. */
async function firstAnswer(client: FilesClient, file: ItemFile): Promise<ObjectAnswer | null> {
  const wait = waitForCheck(client, file);
  wait.begin();
  try {
    return await batchUpload(client, file, wait);
  } catch (error) {
    if (!isOlderEngineAnswer(error)) throw error;
    return null;
  }
}

/**
 * Has the server store the file of an item again when its storage lost it, which the catalog does not know; whether it
 * had. Returns only once the server says that it has the file: whatever fails after its first answer is thrown. An
 * older server cannot be asked: its item is taken as it is.
 */
export async function storedAgain(files: FilesClient, file: ItemFile, tally: Tally): Promise<boolean> {
  const client = forCatalog(files);
  const first = await firstAnswer(client, file);
  if (first === null) return false;
  const before = tally.sent;
  await uploadFile(client, file, { tally, first });
  // Nothing is sent when all parts of an interrupted upload were there; a file can also get lost during the wait.
  return first.status === 'missing' || tally.sent > before;
}

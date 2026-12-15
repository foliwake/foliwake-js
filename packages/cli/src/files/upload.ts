// Uploading one file through the engine's files API (its contract in foliwake/foliwake): an `upload` batch, then the
// whole file in one PUT or its parts in order into the session the server begins (it decides: one PUT up to its part
// size, multipart or spooled beyond), resumed from the part the server expects, then the completion. It holds at
// most one part in memory. A file another caller is uploading now is waited for; a file already stored sends nothing.
// A server may store a large file before its whole check ends (`verifying`): the client waits, and says that the file
// is stored only once the server does.
// Ported from the engine's src/files/upload/client.ts (`uploadFile`), which this package cannot import; keep them in
// step.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

import {
  type BlobId,
  type FilesClient,
  FilesApiError,
  type Unaccepted,
  call,
  filesUrl,
  maxWaitOf,
  sleep,
  unexpectedAnswer,
} from './files-api.js';

/** A file on disk, as the batch declares it. */
export interface LocalFile extends BlobId {
  path: string;
}

/** Where the client sends a file: one PUT of the whole body, or the parts of a session. */
type UploadAction =
  | { href: string; method: 'PUT' }
  | { href: string; partBytes: number; nextPart: number; parts: number; expiresAt: string };

type SessionAction = Extract<UploadAction, { partBytes: number }>;

type ObjectAnswer =
  | { sha256: string; status: 'present' }
  | Unaccepted
  | { sha256: string; status: 'missing'; upload: UploadAction }
  | { sha256: string; status: 'uploading'; retryAfter: number }
  | { sha256: string; status: 'refused'; code: string; message: string };

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const isWhole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

// A session action that fits the file: no method, its part size, the count of parts it gives, a part to send next.
function isSessionAction(upload: Record<string, unknown>, file: BlobId): boolean {
  const { partBytes, parts, nextPart } = upload;
  if (upload.method !== undefined) return false;
  if (!isWhole(partBytes) || partBytes % 64 !== 0 || !isWhole(nextPart)) return false;
  return parts === Math.ceil(file.bytes / partBytes) && partBytes < file.bytes && nextPart <= (parts as number) + 1;
}

/** Whether the batch answer is one of the files API's, about this file (its SHA-256), in a shape that fits it. */
function fitsFile(answer: ObjectAnswer, file: BlobId): boolean {
  if (answer === null || typeof answer !== 'object' || answer.sha256 !== file.sha256) return false;
  if (['present', 'verifying', 'unverified'].includes(answer.status)) return true;
  if (answer.status === 'refused') return typeof answer.code === 'string';
  if (answer.status === 'uploading') return Number.isFinite(answer.retryAfter) && answer.retryAfter >= 0;
  if (answer.status !== 'missing' || answer.upload === null || typeof answer.upload !== 'object') return false;
  const upload = answer.upload as unknown as Record<string, unknown>;
  if (typeof upload.href !== 'string') return false;
  return upload.method === 'PUT' ? upload.partBytes === undefined : isSessionAction(upload, file);
}

/** The `upload` batch of one file. */
async function batchUpload(client: FilesClient, file: BlobId): Promise<ObjectAnswer> {
  const body = JSON.stringify({
    operation: 'upload',
    objects: [{ sha256: file.sha256, bytes: file.bytes, ext: file.ext }],
  });
  const headers = { 'content-type': 'application/json' };
  const answer = await call(client, `${filesUrl(client)}/batch`, { method: 'POST', headers, body });
  const answers = answer.objects;
  if (!Array.isArray(answers) || answers.length !== 1 || !fitsFile(answers[0] as ObjectAnswer, file)) {
    throw unexpectedAnswer(200, 'without one answer of a known shape per file, about that file');
  }
  return answers[0] as ObjectAnswer;
}

/** How a transfer ended: the file is stored and accepted, or stored while its whole check is not over. */
type Sent = 'stored' | 'unaccepted';

/** A call whose answer must say the file is stored (a whole-file PUT, a completion). */
async function callStored(client: FilesClient, url: string, init: RequestInit): Promise<Sent> {
  const { status } = await call(client, url, init);
  if (status === 'present') return 'stored';
  if (status === 'verifying' || status === 'unverified') return 'unaccepted';
  throw unexpectedAnswer(200, 'without saying the file is stored');
}

async function readRange(file: string, offset: number, length: number): Promise<Buffer> {
  const handle = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(length);
    const { bytesRead } = await handle.read(bytes, 0, length, offset);
    if (bytesRead !== length) throw new Error(`${file} changed: ${bytesRead} of ${length} bytes at ${offset}`);
    return bytes;
  } finally {
    await handle.close();
  }
}

async function putWhole(client: FilesClient, file: LocalFile, href: string, tally: Tally): Promise<Sent> {
  const body = await readRange(file.path, 0, file.bytes);
  if (sha256Of(body) !== file.sha256) throw new Error(`${file.path} changed since it was hashed`);
  const sent = await callStored(client, href, { method: 'PUT', body });
  tally.sent += file.bytes;
  return sent;
}

function nextPartIn(answer: Record<string, unknown>): number {
  const { nextPart } = answer;
  if (!isWhole(nextPart)) throw unexpectedAnswer(200, 'without a next part');
  return nextPart;
}

/** One part as the walk sends it: its number, its size and the session's part size. */
interface Part {
  n: number;
  size: number;
  partBytes: number;
}

/** Sends one part; the part the server expects next. */
async function putPart(client: FilesClient, file: LocalFile, href: string, part: Part): Promise<number> {
  const body = await readRange(file.path, (part.n - 1) * part.partBytes, part.size);
  const headers = { 'x-part-sha256': sha256Of(body) };
  return nextPartIn(await call(client, `${href}/parts/${part.n}`, { method: 'PUT', headers, body }));
}

// The part the server expects next: an out-of-order or conflicting answer names it (a conflict without it: asked); a
// rejected part is sent again.
async function sendPart(client: FilesClient, file: LocalFile, href: string, part: Part): Promise<number> {
  try {
    return await putPart(client, file, href, part);
  } catch (error) {
    if (!(error instanceof FilesApiError)) throw error;
    if (error.code === 'PART_REJECTED') return part.n;
    if (error.nextPart !== undefined) return error.nextPart;
    if (error.code === 'UPLOAD_CONFLICT') return nextPartIn(await call(client, href));
    throw error;
  }
}

/** How many part requests an upload may make: every part three times, plus a few completions. */
const requestBudgetOf = (parts: number): number => 3 * parts + 5;

/** The bytes an upload sent that the server took, across every session it began. */
interface Tally {
  sent: number;
}

/** One upload session as the client walks it: where, the part to send next, the bytes sent, requests left. */
interface Walk {
  href: string;
  partBytes: number;
  parts: number;
  n: number;
  tally: Tally;
  left: number;
}

const outOfBudget = (walk: Walk): FilesApiError =>
  new FilesApiError(409, 'UPLOAD_NO_PROGRESS', `The upload made no progress after part ${walk.n - 1}; try again.`);

// Sends parts from walk.n to the last, following the part the server expects.
async function sendParts(client: FilesClient, file: LocalFile, walk: Walk): Promise<void> {
  while (walk.n <= walk.parts) {
    if (walk.left-- <= 0) throw outOfBudget(walk);
    const { n, partBytes, parts } = walk;
    const size = n < parts ? partBytes : file.bytes - (parts - 1) * partBytes;
    const next = await sendPart(client, file, walk.href, { n, size, partBytes });
    if (next > n) walk.tally.sent += size;
    walk.n = next;
    reportPart(client, file, walk);
  }
}

/** What the server has of the file now: every part before the one it expects next. */
function reportPart(client: FilesClient, file: LocalFile, walk: Walk): void {
  const done = Math.min((walk.n - 1) * walk.partBytes, file.bytes);
  client.onTransfer?.({ state: 'sending', file: file.path, done, total: file.bytes });
}

// The completion; null when the server lost parts meanwhile (another process without them): walk.n says which.
async function complete(client: FilesClient, walk: Walk): Promise<Sent | null> {
  try {
    return await callStored(client, `${walk.href}/complete`, { method: 'POST' });
  } catch (error) {
    const isIncomplete = error instanceof FilesApiError && error.code === 'UPLOAD_INCOMPLETE';
    if (!isIncomplete || error.nextPart === undefined) throw error;
    walk.n = error.nextPart;
    return null;
  }
}

async function putParts(client: FilesClient, file: LocalFile, upload: SessionAction, tally: Tally): Promise<Sent> {
  const { href, partBytes, parts } = upload;
  const n = nextPartIn(await call(client, href)); // resume where the server is
  const walk: Walk = { href, partBytes, parts, n, tally, left: requestBudgetOf(parts) };
  reportPart(client, file, walk);
  for (;;) {
    await sendParts(client, file, walk);
    if (walk.left-- <= 0) throw outOfBudget(walk);
    client.onTransfer?.({ state: 'checking', file: file.path });
    const sent = await complete(client, walk);
    if (sent !== null) return sent;
  }
}

const isWholeAction = (upload: UploadAction): upload is Extract<UploadAction, { method: 'PUT' }> =>
  (upload as { method?: unknown }).method === 'PUT';

// A session that ended under the upload (410), or that another client of the same caller completed meanwhile (the
// batch asked again answers present when its file is stored).
const isSessionOver = (error: unknown): boolean =>
  error instanceof FilesApiError && (error.status === 410 || error.code === 'UPLOAD_COMPLETE');

/** How many times an upload whose session ended asks the batch again. */
const NEW_SESSIONS = 2;

// Sends a missing file, counting what the server took; null when its session ended under it and the batch is asked
// again.
async function sendMissing(
  client: FilesClient,
  file: LocalFile,
  upload: UploadAction,
  { tally, again }: { tally: Tally; again: boolean },
): Promise<Sent | null> {
  try {
    if (isWholeAction(upload)) return await putWhole(client, file, upload.href, tally);
    return await putParts(client, file, upload, tally);
  } catch (error) {
    if (again && isSessionOver(error)) return null;
    throw error;
  }
}

/** The code of a file that is stored without a passed check of the whole file. */
export const NOT_VERIFIED = 'FILE_NOT_VERIFIED';

/** Why the server will not accept a stored file now: its check ended without a verdict, or the server says nothing. */
function notVerified({ code, message }: Extract<Unaccepted, { status: 'unverified' }>): FilesApiError {
  const why = code === undefined ? '' : ` ${code}: ${message ?? ''}`;
  return new FilesApiError(409, NOT_VERIFIED, `The file is stored, but no check of the whole file has passed.${why}`);
}

/** The answers that mean "ask again later". */
type Waiting = Extract<ObjectAnswer, { status: 'uploading' | 'verifying' | 'unverified' }>;

const WAIT_OVER: Readonly<Record<Waiting['status'], string>> = {
  uploading: 'Another upload is still running.',
  verifying: 'The file is stored and the server still checks it. Run the command again later: nothing is sent again.',
  unverified: 'The file is stored and waits for its check. Run the command again later: nothing is sent again.',
};

/** Seconds between two questions about a file where the server names none. */
const ASK_AGAIN_S = 5;

/** Waits as long as the server asks; throws when the client has waited since `since` for as long as it may. */
async function waitFor(client: FilesClient, file: LocalFile, answer: Waiting, since: number): Promise<void> {
  if (answer.status === 'unverified' && answer.code !== 'FILE_CHECK_BUSY') throw notVerified(answer);
  const isOver = Date.now() - since >= maxWaitOf(client);
  if (isOver) throw new FilesApiError(409, 'UPLOAD_WAIT_TIMEOUT', WAIT_OVER[answer.status]);
  client.onTransfer?.({ state: answer.status === 'uploading' ? 'elsewhere' : 'checking', file: file.path });
  await sleep(client.pollMs ?? (answer.retryAfter ?? ASK_AGAIN_S) * 1000);
}

const lostAfterSending = (): FilesApiError =>
  new FilesApiError(409, 'UPLOAD_NO_PROGRESS', 'The server took the file and then did not have it; try again.');

/** Uploads one file unless the server has it; how many of its bytes this client sent. */
export async function uploadFile(client: FilesClient, file: LocalFile): Promise<{ sent: number }> {
  let waitingSince = Date.now();
  let newSessions = NEW_SESSIONS;
  const tally: Tally = { sent: 0 };
  for (;;) {
    const answer = await batchUpload(client, file);
    if (answer.status === 'present') return { sent: tally.sent };
    if (answer.status === 'refused') throw new FilesApiError(422, answer.code, answer.message);
    if (answer.status !== 'missing') {
      await waitFor(client, file, answer, waitingSince);
      continue;
    }
    if (newSessions < 0) throw lostAfterSending();
    const sent = await sendMissing(client, file, answer.upload, { tally, again: newSessions-- > 0 });
    if (sent === 'stored') return { sent: tally.sent };
    waitingSince = Date.now(); // the time spent sending is no waiting
  }
}

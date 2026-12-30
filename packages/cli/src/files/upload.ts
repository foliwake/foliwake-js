// Uploading one file through the engine's files API (its contract in foliwake/foliwake): an `upload` batch, then the
// whole file in one PUT or its parts in order into the session the server begins (it decides: one PUT up to its part
// size, multipart or spooled beyond), resumed from the part the server expects, then the completion. It holds at
// most one part in memory. A file another caller is uploading now is waited for; a file already stored sends nothing.
// A server may store a large file before its whole check ends (`verifying`): the client waits, and says that the file
// is stored only once the server does.
// Ported from the engine's src/files/upload/client.ts (`uploadFile`), which this package cannot import; keep them in
// step.
import { createHash } from 'node:crypto';

import { type Pending, type Settled } from './acceptance.js';
import { awaitAcceptance, reasonOf, waitForCheck, waitForOthers, waitOver } from './acceptance.js';
import { NO_ROOM, isRefusal } from './file-end.js';
import type { BlobId } from './files-api.js';
import {
  type FilesClient,
  type Outgoing,
  FilesApiError,
  TIMED_OUT,
  askAgainMs,
  call,
  filesUrl,
  unexpectedAnswer,
} from './files-http.js';
import type { HeldFile } from './held-file.js';
import { requireSound } from './local-check.js';
import type { Wait } from './wait.js';

/** A file as the batch declares it. */
interface StoredFile extends BlobId {
  /** What it is called in messages. */
  path: string;
}

/** A file on this computer. */
export interface LocalFile extends StoredFile {
  /** The file, bound to the state in which it had this SHA-256. */
  held: HeldFile;
}

/** Where the client sends a file: one PUT of the whole body, or the parts of a session. */
type UploadAction =
  | { href: string; method: 'PUT' }
  | { href: string; partBytes: number; nextPart: number; parts: number; expiresAt: string };

type SessionAction = Extract<UploadAction, { partBytes: number }>;

type ObjectAnswer =
  | { sha256: string; status: 'present' }
  | Pending
  | { sha256: string; status: 'missing'; upload: UploadAction }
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
async function batchUpload(client: FilesClient, file: BlobId, wait: Wait): Promise<ObjectAnswer> {
  const { sha256, bytes, ext } = file;
  const json = JSON.stringify({ operation: 'upload', objects: [{ sha256, bytes, ext }] });
  const answer = await call(client, `${filesUrl(client)}/batch`, { method: 'POST', json, wait });
  const answers = answer.objects;
  if (!Array.isArray(answers) || answers.length !== 1 || !fitsFile(answers[0] as ObjectAnswer, file)) {
    throw unexpectedAnswer(200, 'without one answer of a known shape per file, about that file');
  }
  return answers[0] as ObjectAnswer;
}

/** What the server says of a file once it has all its bytes: accepted, or stored while its whole check is not over. */
type Stored = { status: 'present' } | Pending;

/** A call whose answer must say the file is stored (a whole-file PUT, a completion). */
async function callStored(upload: Upload, url: string, outgoing: Outgoing): Promise<Stored> {
  const answer = await call(upload.client, url, { ...outgoing, wait: upload.wait });
  if (answer.status === 'present') return { status: 'present' };
  if (answer.status !== 'verifying' && answer.status !== 'unverified') {
    throw unexpectedAnswer(200, 'without saying the file is stored');
  }
  return { ...answer, sha256: upload.file.sha256 } as Pending;
}

const CHANGED = 'changed since it was hashed; run the command again';

/**
 * The PUT of a whole file, a data file's and a picture's alike, its bytes counted in `tally`: all of them once the
 * server took the file, else those that had left when the request failed, whatever the reason: they were sent.
 * The parts of a session are counted when the server took them (sendParts): one it did not take is sent again.
 */
export async function countedPut<T>(
  { tally, bytes, onProgress }: { tally: Tally; bytes: Uint8Array; onProgress: (sent: number) => void },
  put: (outgoing: Outgoing) => Promise<T>,
): Promise<T> {
  let sentNow = 0;
  const onSent = (done: number) => {
    sentNow = done;
    onProgress(done);
  };
  onSent(0);
  try {
    const answer = await put({ method: 'PUT', file: { bytes, onSent } });
    tally.sent += bytes.byteLength;
    return answer;
  } catch (error) {
    tally.sent += sentNow;
    throw error;
  }
}

/** All bytes of a file that is sent in one request; throws when they are others than were hashed. */
export async function wholeFile(file: LocalFile): Promise<Uint8Array> {
  const bytes = await file.held.read(0, file.bytes);
  if (sha256Of(bytes) !== file.sha256) throw new Error(CHANGED);
  return bytes;
}

async function putWhole(upload: Upload, href: string): Promise<Stored> {
  const { file, tally } = upload;
  const bytes = await wholeFile(file);
  const counted = { tally, bytes, onProgress: (done: number) => reportSent(upload, done) };
  return countedPut(counted, (outgoing) => callStored(upload, href, outgoing));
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
async function putPart(upload: Upload, href: string, part: Part): Promise<number> {
  const { client, file, wait } = upload;
  const start = (part.n - 1) * part.partBytes;
  const bytes = await file.held.read(start, part.size);
  const headers = { 'x-part-sha256': sha256Of(bytes) };
  const onSent = (sent: number) => reportSent(upload, start + sent);
  const outgoing = { method: 'PUT', headers, file: { bytes, onSent }, wait };
  return nextPartIn(await call(client, `${href}/parts/${part.n}`, outgoing));
}

// The part the server expects next: an out-of-order or conflicting answer names it (a conflict without it: asked); a
// rejected part is sent again.
async function sendPart(upload: Upload, href: string, part: Part): Promise<number> {
  try {
    return await putPart(upload, href, part);
  } catch (error) {
    if (!(error instanceof FilesApiError)) throw error;
    if (error.code === 'PART_REJECTED') return part.n;
    if (error.nextPart !== undefined) return error.nextPart;
    if (error.code === 'UPLOAD_CONFLICT') return nextPartIn(await call(upload.client, href, { wait: upload.wait }));
    throw error;
  }
}

/** How many part requests an upload may make: every part three times, plus a few completions. */
const requestBudgetOf = (parts: number): number => 3 * parts + 5;

/** One upload session as the client walks it: where, the part to send next, requests left. */
interface Walk {
  href: string;
  partBytes: number;
  parts: number;
  n: number;
  left: number;
}

const outOfBudget = (walk: Walk): FilesApiError =>
  new FilesApiError(409, 'UPLOAD_NO_PROGRESS', `The upload made no progress after part ${walk.n - 1}; try again.`);

/** How much of the file the server has, or is being sent to it now. */
function reportSent({ client, file }: Upload, done: number): void {
  client.onTransfer?.({ state: 'sending', file: file.path, done, total: file.bytes });
}

// Sends parts from walk.n to the last, following the part the server expects.
async function sendParts(upload: Upload, walk: Walk): Promise<void> {
  while (walk.n <= walk.parts) {
    if (walk.left-- <= 0) throw outOfBudget(walk);
    const { n, partBytes, parts } = walk;
    const size = n < parts ? partBytes : upload.file.bytes - (parts - 1) * partBytes;
    const next = await sendPart(upload, walk.href, { n, size, partBytes });
    if (next > n) {
      upload.tally.sent += size;
      upload.wait.restart(); // for both limits: they have one clock
      upload.last = null;
    }
    walk.n = next;
  }
}

/** Seconds before a session is asked about again that another request was changing. */
const CONFLICT_PAUSE_S = 1;

/**
 * The part a completion that did not happen needs next, or null when it failed for good. The server may have lost parts
 * (another process without them) and says which; or another request changed the session at the same time, which is
 * waited out, and then the session says where it stands.
 */
async function partAfter(upload: Upload, walk: Walk, error: unknown): Promise<number | null> {
  if (!(error instanceof FilesApiError)) return null;
  if (error.code === 'UPLOAD_INCOMPLETE') return error.nextPart ?? null;
  if (error.code !== 'UPLOAD_CONFLICT') return null;
  const { client, wait } = upload;
  if (!(await wait.pause(askAgainMs(client, CONFLICT_PAUSE_S)))) return null;
  return nextPartIn(await call(client, walk.href, { wait }));
}

// The completion; null when it did not happen and the upload goes on from walk.n. The walk's budget bounds how often.
async function complete(upload: Upload, walk: Walk): Promise<Stored | null> {
  upload.client.onTransfer?.({ state: 'checking', file: upload.file.path });
  upload.isAwaited = true;
  try {
    return await callStored(upload, `${walk.href}/complete`, { method: 'POST' });
  } catch (error) {
    const next = await partAfter(upload, walk, error);
    if (next === null) throw error;
    walk.n = next;
    upload.isAwaited = false;
    return null;
  }
}

async function putParts(upload: Upload, { href, partBytes, parts }: SessionAction): Promise<Stored> {
  const n = nextPartIn(await call(upload.client, href, { wait: upload.wait })); // resume where the server is
  const walk: Walk = { href, partBytes, parts, n, left: requestBudgetOf(parts) };
  reportSent(upload, Math.min((n - 1) * partBytes, upload.file.bytes));
  for (;;) {
    await sendParts(upload, walk);
    if (walk.left-- <= 0) throw outOfBudget(walk);
    const stored = await complete(upload, walk);
    if (stored !== null) return stored;
  }
}

const isWholeAction = (action: UploadAction): action is Extract<UploadAction, { method: 'PUT' }> =>
  (action as { method?: unknown }).method === 'PUT';

const putFile = (upload: Upload, action: UploadAction): Promise<Stored> =>
  isWholeAction(action) ? putWhole(upload, action.href) : putParts(upload, action);

// A session that ended under the upload (410), or that another client of the same caller completed meanwhile (the
// batch asked again answers present when its file is stored). One that ended because its file was refused is over for
// good.
const isSessionOver = (error: unknown): boolean =>
  error instanceof FilesApiError && !isRefusal(error) && (error.status === 410 || error.code === 'UPLOAD_COMPLETE');

// The answer was lost or is an error of the server: the server may have done its work all the same, so it is asked.
// A check without a verdict (FILE_CHECK_*) is an answer, and so is a full disk.
function isAnswerLost(error: unknown): boolean {
  if (!(error instanceof FilesApiError)) return error instanceof TypeError;
  if (error.code === NO_ROOM) return false;
  return error.code === TIMED_OUT || (error.status >= 500 && !error.code.startsWith('FILE_CHECK_'));
}

/** Seconds after a lost answer before the server is asked, so that it or a proxy can come back. */
const LOST_PAUSE_S = 3;

/** Whether an upload that failed so goes on when the batch is asked again; a lost answer is waited for first. */
async function mayGoOn({ client, wait }: Upload, error: unknown): Promise<boolean> {
  if (wait.left() === 0) return false;
  if (isAnswerLost(error)) return wait.pause(askAgainMs(client, LOST_PAUSE_S));
  return isSessionOver(error);
}

/** How many times an upload that failed under way asks the batch again. */
const NEW_TRIES = 2;

/** The bytes an upload sent, over all its sessions; the caller has it also when the upload fails. */
export interface Tally {
  sent: number;
}

/**
 * One file on its way: the clock with its two limits, the bytes sent, how often it may start over, and what the server
 * said of it already. The clock runs through every question, pause and change of the answers; only bytes that the
 * server took start it again.
 */
interface Upload {
  client: FilesClient;
  file: LocalFile;
  /** For the server: its check, and other files it is busy with. */
  wait: Wait;
  /** For another caller who uploads the same file, on the same clock. */
  elsewhere: Wait;
  /** Whether the server has all bytes, and its check is waited for. */
  isAwaited: boolean;
  /** The last answer that was waited on since the server took bytes. */
  last: Pending | null;
  tally: Tally;
  triesLeft: number;
  first: Pending | null;
}

const lostAfterSending = (): FilesApiError =>
  new FilesApiError(409, 'UPLOAD_NO_PROGRESS', 'The server took the file and then did not have it; try again.');

/** Sends a missing file; null when that failed in a way that lets the upload go on. */
async function sendMissing(upload: Upload, action: UploadAction): Promise<Stored | null> {
  const mayFail = upload.triesLeft > 0;
  if (upload.triesLeft < 0) throw lostAfterSending();
  upload.triesLeft -= 1;
  try {
    return await putFile(upload, action);
  } catch (error) {
    if (mayFail && (await mayGoOn(upload, error))) return null;
    throw error;
  }
}

/** The limit that holds now, by what was waited on last. */
const phaseOf = ({ last, wait, elsewhere }: Upload): Wait => (last?.status === 'uploading' ? elsewhere : wait);

/** Why an upload failed: the wait that it was in, when that is over. */
function failureOf(upload: Upload, error: unknown): unknown {
  const { file, wait, isAwaited, last } = upload;
  const isCut = error instanceof FilesApiError && error.code === TIMED_OUT && phaseOf(upload).left() === 0;
  if (last !== null && isCut) return waitOver(last);
  return reasonOf(file, wait, isAwaited, error);
}

/** One question to the batch and what follows from it; whether the file is stored and accepted now. */
async function step(upload: Upload): Promise<boolean> {
  const { client, file, wait, elsewhere } = upload;
  const start = (phase: Wait) => batchUpload(client, file, phase);
  const answer = upload.first ?? (await start(phaseOf(upload)));
  upload.first = null;
  if (answer.status === 'refused') throw new FilesApiError(422, answer.code, answer.message);
  const stored = answer.status === 'missing' ? await sendMissing(upload, answer.upload) : answer;
  if (stored === null) return false;
  if (stored.status === 'present') return true;
  upload.last = stored;
  upload.isAwaited = stored.status !== 'uploading';
  const settled = await awaitAcceptance({ client, wait, elsewhere, start }, { ...file, label: file.path }, stored);
  if (settled.status === 'present') return true;
  upload.last = settled.last;
  upload.isAwaited = false; // this client sends the file, on the clock that runs already
  if (phaseOf(upload).left() === 0) throw waitOver(settled.last);
  return false;
}

export interface UploadOptions {
  /** Counts the bytes sent, also of an upload that fails. */
  tally?: Tally;
  /** The server checks the stored file already: only the end of that check is waited for, and no other is begun. */
  first?: Pending | null;
}

/**
 * Uploads one file unless the server has it; how many of its bytes this client sent. When this returns the server has
 * the file, and the file here still has those bytes. One that is known here to be broken is refused before a request.
 */
export async function uploadFile(client: FilesClient, file: LocalFile, options: UploadOptions = {}): Promise<Tally> {
  const { tally = { sent: 0 }, first = null } = options;
  await requireSound(file);
  const wait = waitForCheck(client, file);
  const waits = { wait, elsewhere: waitForOthers(client, wait), isAwaited: false, last: null };
  const upload: Upload = { client, file, ...waits, tally, triesLeft: NEW_TRIES, first };
  wait.begin();
  try {
    while (!(await step(upload)));
  } catch (error) {
    throw failureOf(upload, error);
  }
  await file.held.confirm(file.sha256);
  return tally;
}

/**
 * Whether the store does not hold the file now, whatever else knows of it. It is the question an upload begins with, so
 * an upload that follows goes on from this answer.
 */
export async function isMissing(client: FilesClient, file: StoredFile): Promise<boolean> {
  const wait = waitForCheck(client, file);
  wait.begin();
  return (await batchUpload(client, file, wait)).status === 'missing';
}

/**
 * Waits for a file that the store has and the server has not accepted, when there is no copy of it here. An
 * `unverified` one is asked about with the upload batch, which starts its check and asks for no bytes of a stored file.
 */
export async function awaitStored(client: FilesClient, file: StoredFile, first: Pending): Promise<Settled> {
  const wait = waitForCheck(client, file);
  wait.begin();
  return askUntilAccepted(client, file, { first, wait }).catch((error: unknown) => {
    throw reasonOf(file, wait, true, error);
  });
}

async function askUntilAccepted(
  client: FilesClient,
  file: StoredFile,
  { first, wait }: { first: Pending; wait: Wait },
): Promise<Settled> {
  const start = (phase: Wait) => batchUpload(client, file, phase);
  const answer = first.status === 'unverified' ? await start(wait) : first;
  if (answer.status === 'refused') throw new FilesApiError(422, answer.code, answer.message);
  if (answer.status === 'present' || answer.status === 'missing') return { status: answer.status };
  return awaitAcceptance(
    { client, wait, elsewhere: waitForOthers(client, wait), start },
    { ...file, label: file.path },
    answer,
  );
}

// How a client waits until the server accepts a file: it is stored and its whole check is not over (`verifying`,
// `unverified`), or another caller is uploading it (`uploading`). One waiting phase (wait.ts) bounds it all. Ported
// from the engine's src/files/upload/client-check.ts (foliwake/foliwake), which this package cannot import.
import { DATA_KINDS, LARGE_FILE_BYTES } from './data-kinds.js';
import { UNFINISHED, isRefusal } from './file-end.js';
import { type BlobId, type CheckAnswer, type Unaccepted, checkBlob } from './files-api.js';
import { type FilesClient, FilesApiError, TIMED_OUT, askAgainMs, maxWaitOf } from './files-http.js';
import type { Amount } from './transfer-event.js';
import { Wait } from './wait.js';

/** A file another caller is uploading now. */
export interface Elsewhere {
  sha256: string;
  status: 'uploading';
  retryAfter: number;
  progress?: unknown;
}

/** An answer that means "ask again later", and one that ends the wait. */
export type Pending = Unaccepted | Elsewhere;
export type Settled = { status: 'present' | 'missing' };
/** The end of a wait, and the last answer before it. */
export type Awaited = Settled & { last: Pending };

const isSettled = (answer: { status: string }): answer is Settled =>
  answer.status === 'present' || answer.status === 'missing';

/** A file this client waits for: what is asked of the server, and how the person is told about it. */
export interface AwaitedFile extends BlobId {
  label: string;
}

/** The codes of a wait whose time is over: for another caller's upload, and for the server's check. */
const OTHER_UPLOAD_OVER = 'UPLOAD_WAIT_TIMEOUT';
const CHECK_OVER = 'FILE_CHECK_WAIT_TIMEOUT';

const CHECK_OVER_TEXT =
  'The server has not accepted the file in time. Run the same command again: it goes on where the server is, and ' +
  'nothing the server has is sent twice.';

const checkOver = (): FilesApiError => new FilesApiError(409, CHECK_OVER, CHECK_OVER_TEXT);

/** The failure of a wait that this answer began, once its time is over. */
export function waitOver({ status }: Pending): FilesApiError {
  if (status !== 'uploading') return checkOver();
  const text = 'Another upload of the file is still running. Run the command again later.';
  return new FilesApiError(409, OTHER_UPLOAD_OVER, text);
}

/** Throws when the server says that its check ended without a verdict: waiting longer would not bring one. */
function requireNoEnd(answer: Pending): void {
  if (answer.status !== 'unverified' || answer.code !== UNFINISHED) return;
  throw new FilesApiError(503, UNFINISHED, answer.message ?? 'The check did not finish; try again.');
}

/**
 * How far the server says it is: the parts of another caller's upload. For a check the files API has no progress yet;
 * `{ done, total }` is shown as soon as a server sends it.
 */
function progressOf(answer: Pending): Amount | undefined {
  const { progress } = answer as { progress?: Partial<Record<string, unknown>> | null };
  const done = progress?.done ?? progress?.received;
  const total = progress?.total ?? progress?.parts;
  return typeof done === 'number' && typeof total === 'number' && total > 0 ? { done, total } : undefined;
}

// A question that failed on its way says nothing about the file: the next one may reach the server.
const isPassing = (error: unknown): boolean => {
  if (!(error instanceof FilesApiError)) return error instanceof TypeError;
  return error.status >= 500 || error.status === 429 || error.code === TIMED_OUT;
};

/** The server's check of a large file may take 3 minutes and 1 more for each 100 MiB; 5 are for the files before it. */
const checkLimitMs = (bytes: number): number => (8 + bytes / (100 * 1024 * 1024)) * 60_000;

/** The extension under which the media catalog keeps a file that nobody checks and that is only downloaded. */
export const DOWNLOAD_EXT = 'fwdl';

/**
 * Whether the server may answer for the stored file only after it checked it, apart from the upload: a large indexed
 * file or video always, a large download when the server stopped before it noted that the file is whole.
 */
export function isCheckedLater({ bytes, ext }: BlobId): boolean {
  if (ext === DOWNLOAD_EXT) return bytes > LARGE_FILE_BYTES;
  const format = DATA_KINDS.flatMap((kind) => kind.formats).find((each) => each.ext === `.${ext}`);
  return format?.validate === 'stream' && bytes > LARGE_FILE_BYTES;
}

/** The waiting phase for the server's check of a file, and for a server that is busy with others. */
export function waitForCheck(client: FilesClient, file: BlobId): Wait {
  const limitMs = isCheckedLater(file) ? checkLimitMs(file.bytes) : maxWaitOf(client);
  return new Wait(client.maxWaitMs ?? limitMs);
}

/**
 * The reason a file that is checked later was not accepted. The time for its check covers the completion, its recovery
 * and every question. Once it is over, or the server stops answering within it, that is the reason, whatever the last
 * request failed with. What the server said of the file or of its check stays. `isAwaited`: the server has the bytes.
 */
export function reasonOf(file: BlobId, wait: Wait, isAwaited: boolean, error: unknown): unknown {
  if (!isCheckedLater(file) || isRefusal(error)) return error;
  if (!(error instanceof FilesApiError)) return error instanceof TypeError && wait.left() === 0 ? checkOver() : error;
  if (error.code === UNFINISHED) return error;
  const isStalled = isAwaited && error.code === TIMED_OUT;
  return isStalled || wait.left() === 0 ? checkOver() : error;
}

/** The limit for another caller who uploads the same file, on the one clock of the upload. */
export const waitForOthers = (client: FilesClient, wait: Wait): Wait => wait.withLimit(maxWaitOf(client));

/**
 * The wait of one file: its two limits on one clock, which the caller keeps over all waits of an upload, and the upload
 * batch, which starts the check of a stored file.
 */
export interface Waiting {
  client: FilesClient;
  wait: Wait;
  elsewhere: Wait;
  start: (wait: Wait) => Promise<CheckAnswer | Pending | Settled>;
}

/** Asks; a question that fails on its way is no answer, so the last one stands. */
async function askAgain(question: () => Promise<CheckAnswer | Pending | Settled>, last: Pending) {
  try {
    return await question();
  } catch (error) {
    if (!isPassing(error)) throw error;
    return last;
  }
}

const stateOf = (answer: Pending): 'elsewhere' | 'queued' | 'checking' => {
  if (answer.status === 'uploading') return 'elsewhere';
  return answer.status === 'unverified' && answer.code === 'FILE_CHECK_BUSY' ? 'queued' : 'checking';
};

/**
 * Waits from the pending answer `first` until the server has accepted the file (`present`) or does not have it
 * (`missing`); throws its refusal, a check without a verdict or the end of the wait. The upload batch is asked until a
 * check runs, then `check` only, which starts none. `unverified` without a code claims nothing: another process of the
 * server may have answered, so the wait goes on.
 */
export async function awaitAcceptance(waiting: Waiting, file: AwaitedFile, first: Pending): Promise<Awaited> {
  const { client, wait, elsewhere, start } = waiting;
  let isChecking = false;
  let last = first;
  for (;;) {
    requireNoEnd(last);
    if (last.status === 'uploading') elsewhere.sawOthersAt(progressOf(last)?.done ?? 0);
    isChecking ||= last.status === 'verifying';
    client.onTransfer?.({ state: stateOf(last), file: file.label, progress: progressOf(last) });
    const phase = last.status === 'uploading' ? elsewhere : wait;
    if (!(await phase.pause(askAgainMs(client, last.retryAfter)))) throw waitOver(last);
    const question = () => (isChecking ? checkBlob(client, file, phase) : start(phase));
    const answer = await askAgain(question, last);
    if (answer.status === 'refused') throw new FilesApiError(422, answer.code, answer.message);
    if (isSettled(answer)) return { status: answer.status, last };
    last = answer as Pending;
  }
}

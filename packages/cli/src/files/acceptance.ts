// How a client waits until the server accepts a file: it is stored and its whole check is not over (`verifying`,
// `unverified`), or another caller is uploading it (`uploading`). One waiting phase (wait.ts) bounds it all. Ported
// from the engine's src/files/upload/client-check.ts (foliwake/foliwake), which this package cannot import.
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

const isSettled = (answer: { status: string }): answer is Settled =>
  answer.status === 'present' || answer.status === 'missing';

/** A file this client waits for: what is asked of the server, and how the person is told about it. */
export interface Awaited extends BlobId {
  label: string;
}

/** The code of a file that is stored without a passed check of the whole file. */
export const NOT_VERIFIED = 'FILE_NOT_VERIFIED';
/** The code of a wait whose time is over. */
export const WAIT_OVER = 'UPLOAD_WAIT_TIMEOUT';

type Unverified = Extract<Unaccepted, { status: 'unverified' }>;

/** Why the server will not accept a stored file now: its check ended without a verdict, or nobody checks it. */
export function notVerified({ code, message }: Unverified): FilesApiError {
  const why = code === undefined ? '' : ` ${code}: ${message ?? ''}`;
  return new FilesApiError(409, NOT_VERIFIED, `The file is stored, but no check of the whole file has passed.${why}`);
}

const WAIT_OVER_TEXT: Readonly<Record<Pending['status'], string>> = {
  uploading: 'Another upload of the file is still running. Run the command again later.',
  verifying: 'The file is stored and the server still checks it. Run the command again later: nothing is sent again.',
  unverified: 'The file is stored and waits for its check. Run the command again later: nothing is sent again.',
};

const waitOver = (answer: Pending): FilesApiError =>
  new FilesApiError(409, WAIT_OVER, WAIT_OVER_TEXT[answer.status]);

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

/** The wait of one file: where it is asked about, for how long, and how its check is started when nobody runs it. */
export interface Waiting {
  client: FilesClient;
  wait: Wait;
  /** The upload batch, which starts or joins the check of a stored file; null: this client only asks. */
  start: (() => Promise<CheckAnswer | Pending | Settled>) | null;
}

/** The check of a very large file takes the server 3 minutes and 1 more for each 100 MiB; 5 are for its queue. */
const checkLimitMs = (bytes: number): number => (8 + bytes / (100 * 1024 * 1024)) * 60_000;

/** The waiting phase of a file of this size, the same with a copy of it here and without one. */
export const waitForFile = (client: FilesClient, bytes: number): Wait =>
  new Wait(client.maxWaitMs ?? Math.max(maxWaitOf(client), checkLimitMs(bytes)));

/** The next answer: `check` while a check runs; the upload batch when the server runs none. */
async function ask({ client, wait, start }: Waiting, file: Awaited, last: Pending) {
  try {
    const isRunning = last.status === 'verifying';
    return isRunning || start === null ? await checkBlob(client, file, wait) : await start();
  } catch (error) {
    if (!isPassing(error)) throw error;
    return last;
  }
}

/** An `unverified` that no waiting changes: the check ended without a verdict, or nobody will start one. */
function isFinal(answer: Pending, isStarted: boolean): answer is Unverified {
  if (answer.status !== 'unverified' || answer.code === 'FILE_CHECK_BUSY') return false;
  return answer.code !== undefined || !isStarted;
}

/**
 * Waits from the pending answer `first` until the server has accepted the file (`present`) or does not have it
 * (`missing`); throws its refusal, a check without a verdict or the end of the wait. `unverified` without a code does
 * not end the wait once a check was seen or may be started: another process of the server may have answered.
 */
export async function awaitAcceptance(waiting: Waiting, file: Awaited, first: Pending): Promise<Settled> {
  const { client, wait, start } = waiting;
  let isStarted = start !== null;
  let last = first;
  for (;;) {
    isStarted ||= last.status === 'verifying';
    if (isFinal(last, isStarted)) throw notVerified(last);
    const state = last.status === 'uploading' ? 'elsewhere' : 'checking';
    client.onTransfer?.({ state, file: file.label, progress: progressOf(last) });
    if (!(await wait.pause(askAgainMs(client, last.retryAfter)))) throw waitOver(last);
    const answer = await ask(waiting, file, last);
    if (answer.status === 'refused') throw new FilesApiError(422, answer.code, answer.message);
    if (isSettled(answer)) return { status: answer.status };
    last = answer as Pending;
  }
}

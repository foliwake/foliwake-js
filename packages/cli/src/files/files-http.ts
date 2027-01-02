// One request of the engine's files API (its contract in foliwake/foliwake) with the sign-in key: where the key may go,
// what an answer must look like, how long a request may take, and when it is sent again. Ported from the engine's
// src/files/upload/client.ts (`call`, `ownUrl`), which this package cannot import. Keep them in step.
import type { TransferEvent } from './transfer-event.js';
import { Wait } from './wait.js';

/** Where the files API is and who asks: the server's origin, the site and a sign-in key. */
export interface FilesClient {
  /** The server's origin, `https://foliwake.example`. */
  origin: string;
  site: string;
  /** A sign-in key (Bearer) whose grant has `files.write` on the site; for the media catalog `media.write`. */
  token: string;
  /** What the files are for: the data files of sources (absent), or items of the media catalog. */
  purpose?: 'catalog';
  fetch?: typeof globalThis.fetch;
  /** The limit of one waiting phase (wait.ts); default 30 minutes, and more for the check of a very large file. */
  maxWaitMs?: number;
  /** The limit of one request without a file in it; default 5 minutes. */
  answerMs?: number;
  /** How long to wait before asking again; default what the server says (`retryAfter`). */
  pollMs?: number;
  onTransfer?(event: TransferEvent): void;
  /** Ends requests and pauses that are under way; none is begun after it. */
  signal?: AbortSignal;
}

/**
 * A refusal of the server: its HTTP status, code and message, the part to send next and the seconds to wait before
 * the same request is sent again, where it says them.
 */
export class FilesApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
    readonly nextPart?: number,
    readonly retryAfter?: number,
  ) {
    super(`${code}: ${detail}`);
  }
}

const REDACTED = '[redacted]';

export const unexpectedAnswer = (status: number, what: string): FilesApiError =>
  new FilesApiError(status, 'UPLOAD_UNEXPECTED_ANSWER', `The server answered ${what}, not the files API.`);

/**
 * The files API of the site, `<origin>/api/sites/<site>/files`; the one for the media catalog, with the same requests
 * and rules of its own, is below `media/`.
 */
export const filesUrl = ({ origin, site, purpose }: FilesClient): string =>
  `${origin}/api/sites/${encodeURIComponent(site)}/${purpose === 'catalog' ? 'media/files' : 'files'}`;

/** The same server and site, for files that become items of the media catalog. */
export const forCatalog = (client: FilesClient): FilesClient => ({ ...client, purpose: 'catalog' });

/**
 * The key goes only to the server it belongs to: an address the server names (an upload `href`) on another origin
 * is refused.
 */
export function ownUrl(client: FilesClient, url: string): string {
  const parsed = new URL(url);
  if (parsed.origin === new URL(client.origin).origin) return parsed.href;
  throw new FilesApiError(0, 'UPLOAD_FOREIGN_ADDRESS', 'The server named an upload address on another origin.');
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The answer without the key in any of its texts: what a server says is printed, also with --debug and in the answer of
 * --json. Done on the parsed value, since JSON can write the same text in many ways.
 */
function withoutKey(value: unknown, key: string): unknown {
  if (typeof value === 'string') return value.replaceAll(key, REDACTED);
  if (Array.isArray(value)) return value.map((each) => withoutKey(each, key));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, withoutKey(each, key)]));
}

// The answer's JSON object: a 200 must be one (a proxy's HTML page is no answer of the files API).
async function answerOf(client: FilesClient, response: Response): Promise<Record<string, unknown>> {
  const body = withoutKey(parsed(await response.text()), client.token);
  const isObject = body !== null && typeof body === 'object' && !Array.isArray(body);
  if (!isObject && response.ok) throw unexpectedAnswer(response.status, 'with something other than JSON');
  return isObject ? (body as Record<string, unknown>) : {};
}

async function refusalOf(client: FilesClient, response: Response): Promise<FilesApiError> {
  const body = await answerOf(client, response);
  const error = (body.error ?? {}) as { code?: string; message?: string; nextPart?: number; retryAfter?: number };
  const { code = 'HTTP_ERROR', message = '', nextPart, retryAfter } = error;
  return new FilesApiError(response.status, code, message, nextPart, retryAfter);
}

// The files API never redirects. A redirect is not followed: it could carry the file's bytes to another origin.
const isRedirect = (response: Response): boolean =>
  response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);

const redirected = (status: number): FilesApiError =>
  new FilesApiError(status, 'UPLOAD_REDIRECTED', 'The server answered with a redirect; the files API never redirects.');

/** What a request sends: bytes of a file (told to `onSent` as they leave), or a JSON text. */
export interface Outgoing {
  method?: string;
  headers?: Record<string, string>;
  json?: string;
  file?: { bytes: Uint8Array; onSent?: (sent: number) => void };
  /** The waiting phase this request belongs to; default: one of its own. */
  wait?: Wait;
}

/** The size of the pieces a file leaves in, so that its progress is known. */
const PIECE_BYTES = 64 * 1024;

/**
 * The bytes as a stream in pieces; made again for each try, since a stream is read once. `onAllSent`: the last piece
 * has left.
 */
function streamOf(file: NonNullable<Outgoing['file']>, onAllSent: () => void): ReadableStream<Uint8Array> {
  const { bytes, onSent } = file;
  let at = 0;
  return new ReadableStream(
    {
      pull(controller) {
        if (at > 0) onSent?.(at);
        if (at >= bytes.length) {
          onAllSent();
          return controller.close();
        }
        controller.enqueue(bytes.subarray(at, at + PIECE_BYTES));
        at = Math.min(at + PIECE_BYTES, bytes.length);
      },
    },
    { highWaterMark: 0 },
  );
}

function initOf(client: FilesClient, outgoing: Outgoing, limit: RequestLimit): RequestInit {
  const { method = 'GET', json, file } = outgoing;
  const headers: Record<string, string> = { authorization: `Bearer ${client.token}`, ...outgoing.headers };
  const signal = client.signal === undefined ? limit.signal : AbortSignal.any([limit.signal, client.signal]);
  const init = { method, headers, signal, redirect: 'manual' as const };
  if (json !== undefined) headers['content-type'] = 'application/json';
  if (file === undefined) return { ...init, body: json ?? null };
  headers['content-length'] = String(file.bytes.length);
  return { ...init, body: streamOf(file, () => limit.allSent()), duplex: 'half' } as RequestInit;
}

/** The code of a request that got no answer in time. */
export const TIMED_OUT = 'SERVER_TIMEOUT';

const timedOut = (ms: number): FilesApiError =>
  new FilesApiError(0, TIMED_OUT, `The server did not answer within ${Math.ceil(ms / 1000)} s.`);

/** How long the server may take to answer. A check of a whole file in a request takes it up to 3 minutes. */
const ANSWER_MS = 5 * 60 * 1000;
/** The slowest connection a file is sent over. */
const SLOWEST_BYTES_PER_MS = 16;

/**
 * The time one request may take. First its bytes are sent, as long as a slow connection needs; the clock of the waiting
 * phase stands still meanwhile. Then the server answers: within the limit of an answer, and within the phase.
 */
class RequestLimit {
  private readonly abort = new AbortController();
  private readonly goOnWaiting: () => void;
  private timer: NodeJS.Timeout | undefined;
  private ms = 0;

  constructor(
    private readonly answerMs: number,
    private readonly wait: Wait,
    fileBytes: number | null,
  ) {
    this.goOnWaiting = fileBytes === null ? () => undefined : wait.stopClock();
    if (fileBytes === null) this.allSent();
    else this.limitTo(answerMs + fileBytes / SLOWEST_BYTES_PER_MS);
  }

  get signal(): AbortSignal {
    return this.abort.signal;
  }

  /** The request has left: from now on the server is waited for. */
  allSent(): void {
    this.goOnWaiting();
    this.limitTo(Math.min(this.answerMs, this.wait.left()));
  }

  /** The request is over, also when the server answered before it had all the bytes. */
  end(): void {
    clearTimeout(this.timer);
    this.goOnWaiting();
  }

  /** An answer that comes after the phase does not count: a busy computer may hear it before the timer. */
  requireInTime(): void {
    if (this.wait.left() === 0) this.abort.abort();
    this.signal.throwIfAborted();
  }

  /** The error of a request that this limit ended, else the one it failed with. */
  reasonOf(error: unknown): unknown {
    return this.signal.aborted ? timedOut(this.ms) : error;
  }

  private limitTo(ms: number): void {
    clearTimeout(this.timer);
    this.ms = ms;
    this.timer = setTimeout(() => this.abort.abort(), Math.ceil(ms));
  }
}

/** One request, never through a redirect; `read` takes what is wanted of its answer, within the same limit. */
async function sendOnce<T>(
  client: FilesClient,
  url: string,
  outgoing: Outgoing & { wait: Wait },
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const { file, wait } = outgoing;
  const limit = new RequestLimit(client.answerMs ?? ANSWER_MS, wait, file?.bytes.length ?? null);
  try {
    const response = await (client.fetch ?? globalThis.fetch)(url, initOf(client, outgoing, limit));
    if (isRedirect(response)) throw redirected(response.status);
    const result = await read(response);
    limit.requireInTime();
    return result;
  } catch (error) {
    throw limit.reasonOf(error);
  } finally {
    limit.end();
  }
}

/** How often a request the server rate-limited is sent again, and how long that may take in all. */
const RATE_LIMIT_TRIES = 8;
const RATE_LIMIT_WAIT_MS = 150_000;
/** The first pause after a `429` without `Retry-After`; it doubles, up to RATE_LIMIT_MAX_PAUSE_MS. */
const RATE_LIMIT_FIRST_PAUSE_MS = 2_000;
const RATE_LIMIT_MAX_PAUSE_MS = 30_000;
/** Seconds between two questions where the server names none. */
const ASK_AGAIN_S = 5;
/** A server that asks for no pause at all is not asked more often than this. */
const SHORTEST_PAUSE_MS = 100;

/** The pause before a question is asked again: what the server says (`retryAfter`, in seconds). */
export const askAgainMs = (client: FilesClient, retryAfter: number = ASK_AGAIN_S): number =>
  client.pollMs ?? Math.max(retryAfter * 1000, SHORTEST_PAUSE_MS);

/** How long one waiting phase may take. */
export const maxWaitOf = (client: FilesClient): number => client.maxWaitMs ?? 30 * 60 * 1000;

/** The seconds of a `Retry-After`; undefined without one that is a number. */
function secondsOf(asked: string | null): number | undefined {
  const seconds = asked === null ? Number.NaN : Number(asked);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

/** The pause the server asks for (`Retry-After` in seconds), else the backoff of this try. */
function rateLimitPause(asked: string | null, tryIndex: number): number {
  const seconds = secondsOf(asked);
  if (seconds !== undefined) return seconds * 1000;
  return Math.min(RATE_LIMIT_FIRST_PAUSE_MS * 2 ** tryIndex, RATE_LIMIT_MAX_PAUSE_MS);
}

const rateLimited = (detail: string, tries: number): FilesApiError =>
  new FilesApiError(
    429,
    'RATE_LIMITED',
    `${detail} The server still limits this key's file requests after ${tries} tries; wait a minute and run the ` +
      'command again (files stored so far stay stored).',
  );

/**
 * What a busy server answers: that the same request may be sent again after `retryAfter` seconds. It checks or receives
 * other files, sends as many as it can, or its storage asked for fewer requests. What it did of the request before is
 * safe to ask for again: a stored file is found, and a part is sent anew.
 */
const BUSY: ReadonlySet<string> = new Set(['FILE_CHECK_BUSY', 'FILE_UPLOADS_BUSY', 'STORE_BUSY', 'DOWNLOADS_BUSY']);

/** The waits of one request: for the rate limit, and for a busy server. */
interface Retries {
  limitedTries: number;
  limited: Wait;
  busy: Wait;
  /** Whose other requests wait too (budgetOf). */
  budget: string;
}

/**
 * Until when no request is sent, by what the server counts together, since it limited one of them. Uploads that went on
 * beside a waiting one would use up what that waits for, until its tries are over.
 */
const heldUntil = new Map<string, number>();

/** The requests that the server counts together: those of an account, apart for parts, originals and all others. */
function budgetOf({ origin, token }: FilesClient, url: string): string {
  const { pathname } = new URL(url, origin);
  const kind = /\/(uploads|media\/items)\//.exec(pathname)?.[1] ?? 'files';
  return `${kind} ${origin} ${token}`;
}

/** How long the requests of a budget are held from now on; 0: they may be sent. */
function heldFor(budget: string): number {
  const ms = (heldUntil.get(budget) ?? 0) - performance.now();
  if (ms <= 0) heldUntil.delete(budget);
  return Math.max(0, ms);
}

const holdAll = (budget: string, ms: number): void =>
  void heldUntil.set(budget, performance.now() + Math.max(ms, heldFor(budget)));

const NO_TURN =
  'The server limits the file requests of this account, and the time to wait for it is over. Run the command again ' +
  '(files stored so far stay stored).';

/** Waits until a request may be sent, and never longer than its phase: once that is over, it is not sent. */
async function waitForTurn(client: FilesClient, budget: string, wait: Wait, last: FilesApiError | null): Promise<void> {
  // Looked at again after each pause: another request may have been limited meanwhile.
  for (let ms = heldFor(budget); ms > 0; ms = heldFor(budget)) {
    if (!(await wait.pause(ms, client.signal))) throw last ?? new FilesApiError(429, 'RATE_LIMITED', NO_TURN);
  }
  if (last !== null && wait.left() === 0) throw last;
}

/** A `429 RATE_LIMITED`: waited out, a bounded number of times; throws when it was tried enough. */
async function waitForRate(
  client: FilesClient,
  refusal: FilesApiError,
  asked: string | null,
  retries: Retries,
): Promise<void> {
  const pause = rateLimitPause(asked, retries.limitedTries);
  retries.limitedTries += 1;
  if (retries.limitedTries >= RATE_LIMIT_TRIES) throw rateLimited(refusal.detail, retries.limitedTries);
  holdAll(retries.budget, pause);
  // Within a waiting phase the pause is no longer than the phase has left.
  const isInTime = await retries.limited.pause(Math.min(pause, retries.busy.left()), client.signal);
  if (!isInTime) throw rateLimited(refusal.detail, retries.limitedTries);
}

async function waitToRetry(client: FilesClient, refusal: FilesApiError, asked: string | null, retries: Retries) {
  if (refusal.status === 429 && refusal.code === 'RATE_LIMITED') return waitForRate(client, refusal, asked, retries);
  if (!BUSY.has(refusal.code)) throw refusal;
  const pause = askAgainMs(client, refusal.retryAfter ?? secondsOf(asked));
  if (!(await retries.busy.pause(pause, client.signal))) throw refusal;
}

/** What one try ended with: what was read of the answer, or a refusal and its `Retry-After`. */
type Tried<T> = { value: T } | { refusal: FilesApiError; retryAfter: string | null };

/**
 * One request of the files API with the key; a refusal throws FilesApiError. The engine allows 120 batch and
 * whole-file requests a minute per account: a `429 RATE_LIMITED` is waited out and sent again. So is a request that a
 * busy server put off.
 */
export async function request<T>(
  client: FilesClient,
  url: string,
  outgoing: Outgoing,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const busy = outgoing.wait ?? new Wait(maxWaitOf(client));
  const own = ownUrl(client, url);
  const budget = budgetOf(client, own);
  const retries: Retries = { limitedTries: 0, limited: new Wait(RATE_LIMIT_WAIT_MS), busy, budget };
  const tried = async (response: Response): Promise<Tried<T>> => {
    if (response.ok) return { value: await read(response) };
    return { refusal: await refusalOf(client, response), retryAfter: response.headers.get('retry-after') };
  };
  let last: FilesApiError | null = null;
  for (;;) {
    await waitForTurn(client, retries.budget, busy, last);
    const result = await sendOnce(client, own, { ...outgoing, wait: busy }, tried).catch((error: unknown) => {
      // The last question was cut short by the end of the phase: what the server said before is the reason.
      throw last !== null && busy.left() === 0 ? last : error;
    });
    if ('value' in result) return result.value;
    last = result.refusal;
    await waitToRetry(client, result.refusal, result.retryAfter, retries);
  }
}

/** One request whose answer is JSON. */
export const call = (client: FilesClient, url: string, outgoing: Outgoing = {}): Promise<Record<string, unknown>> =>
  request(client, url, outgoing, (response) => answerOf(client, response));

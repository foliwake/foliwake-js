// The engine's files API as a push from a project folder and the `asset` commands use it (the engine's files API
// contract, foliwake/foliwake): one request with the sign-in key, the `check` batch (what the site's store has;
// nothing begun) and the download of a stored file. Ported from the engine's src/files/upload/client.ts (`call`,
// `ownUrl`) and src/files/local/server-files.ts (`checkBlobs`, `downloadBlob`), which this package cannot import.
// Keep them in step.
import { Readable } from 'node:stream';

/** What a transfer tells a person who waits for it. */
export type TransferEvent =
  | { state: 'sending' | 'receiving'; file: string; done: number; total: number }
  /** `checking`: the server checks the whole file; `elsewhere`: another caller is uploading the same file. */
  | { state: 'checking' | 'elsewhere'; file: string };

/** Where the files API is and who asks: the server's origin, the site and a sign-in key. */
export interface FilesClient {
  /** The server's origin, `https://foliwake.example`. */
  origin: string;
  site: string;
  /** A sign-in key (Bearer) whose grant has `files.write` on the site. */
  token: string;
  fetch?: typeof globalThis.fetch;
  /** How long to wait for another caller's upload of the same file; default 30 minutes. */
  maxWaitMs?: number;
  /** How long to wait before asking again about such a file; default what the server says (`retryAfter`). */
  pollMs?: number;
  onTransfer?(event: TransferEvent): void;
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

/** A stored file as the API names it: its SHA-256, size and extension (without the dot). */
export interface BlobId {
  sha256: string;
  bytes: number;
  ext: string;
}

/**
 * A large file that is stored and not accepted yet: the server checks it whole (`verifying`), or no check of it has
 * passed (`unverified`; the code says why, where the server knows).
 */
export type Unaccepted =
  | { sha256: string; status: 'verifying'; retryAfter?: number }
  | { sha256: string; status: 'unverified'; code?: string; message?: string; retryAfter?: number };

/** One answer of a `check` batch. */
export type CheckAnswer =
  | { sha256: string; status: 'present' | 'missing' }
  | Unaccepted
  | { sha256: string; status: 'refused'; code: string; message: string };

/** At most this many objects per batch (the engine's MAX_BATCH_OBJECTS). */
export const MAX_BATCH_OBJECTS = 1000;

export const unexpectedAnswer = (status: number, what: string): FilesApiError =>
  new FilesApiError(status, 'UPLOAD_UNEXPECTED_ANSWER', `The server answered ${what}, not the files API.`);

/** The files API of the site: `<origin>/api/sites/<site>/files`. */
export const filesUrl = (client: FilesClient): string =>
  `${client.origin}/api/sites/${encodeURIComponent(client.site)}/files`;

/**
 * The key goes only to the server it belongs to: an address the server names (an upload `href`) on another origin
 * is refused.
 */
export function ownUrl(client: FilesClient, url: string): string {
  const parsed = new URL(url);
  if (parsed.origin === new URL(client.origin).origin) return parsed.href;
  throw new FilesApiError(0, 'UPLOAD_FOREIGN_ADDRESS', 'The server named an upload address on another origin.');
}

// The answer's JSON object: a 200 must be one (a proxy's HTML page is no answer of the files API).
async function answerOf(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  const isObject = body !== null && typeof body === 'object' && !Array.isArray(body);
  if (!isObject && response.ok) throw unexpectedAnswer(response.status, 'with something other than JSON');
  return isObject ? (body as Record<string, unknown>) : {};
}

// The files API never redirects. A redirect is not followed: it could carry the file's bytes to another origin.
const isRedirect = (response: Response): boolean =>
  response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400);

const redirected = (status: number): FilesApiError =>
  new FilesApiError(status, 'UPLOAD_REDIRECTED', 'The server answered with a redirect; the files API never redirects.');

/** One request: never through a redirect. */
async function send(client: FilesClient, url: string, init: RequestInit): Promise<Response> {
  const headers = { authorization: `Bearer ${client.token}`, ...(init.headers as Record<string, string>) };
  const request = { ...init, headers, redirect: 'manual' as const };
  const response = await (client.fetch ?? globalThis.fetch)(ownUrl(client, url), request);
  if (isRedirect(response)) throw redirected(response.status);
  return response;
}

/** How often a request the server rate-limited is sent again, and how long the waits may take in all. */
const RATE_LIMIT_TRIES = 8;
const RATE_LIMIT_WAIT_MS = 150_000;
/** The first pause after a `429` without `Retry-After`; it doubles, up to RATE_LIMIT_MAX_PAUSE_MS. */
const RATE_LIMIT_FIRST_PAUSE_MS = 2_000;
const RATE_LIMIT_MAX_PAUSE_MS = 30_000;
/** The pause before a request is sent again that found every check thread of the server busy, where it names none. */
const CHECK_BUSY_PAUSE_MS = 5_000;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long a client waits in all for a busy server, its check of a file, or another caller's upload. */
export const maxWaitOf = (client: FilesClient): number => client.maxWaitMs ?? 30 * 60 * 1000;

/** The pause the server asks for (`Retry-After` in seconds), else the backoff of this try. */
function pauseOf(response: Response, tryIndex: number): number {
  const asked = Number(response.headers.get('retry-after'));
  if (response.headers.has('retry-after') && Number.isFinite(asked) && asked >= 0) return asked * 1000;
  return Math.min(RATE_LIMIT_FIRST_PAUSE_MS * 2 ** tryIndex, RATE_LIMIT_MAX_PAUSE_MS);
}

const rateLimited = (detail: string): FilesApiError =>
  new FilesApiError(
    429,
    'RATE_LIMITED',
    `${detail} The server still limits this key's file requests after ${RATE_LIMIT_TRIES} tries; wait a minute ` +
      'and run the command again (files stored so far stay stored).',
  );

async function refusalOf(response: Response): Promise<FilesApiError> {
  const body = await answerOf(response);
  const error = (body.error ?? {}) as { code?: string; message?: string; nextPart?: number; retryAfter?: number };
  const { code = 'HTTP_ERROR', message = '', nextPart, retryAfter } = error;
  return new FilesApiError(response.status, code, message, nextPart, retryAfter);
}

/** The waits of one request: how often it was rate-limited, and how long it waited for each reason. */
interface Waits {
  limitedTries: number;
  limitedMs: number;
  busyMs: number;
}

/** A `429 RATE_LIMITED`: the pause before the request is sent again; throws when it was tried enough. */
function limitedPause(response: Response, refusal: FilesApiError, waits: Waits): number {
  const pause = pauseOf(response, waits.limitedTries);
  waits.limitedTries += 1;
  waits.limitedMs += pause;
  if (waits.limitedTries >= RATE_LIMIT_TRIES || waits.limitedMs > RATE_LIMIT_WAIT_MS) throw rateLimited(refusal.detail);
  return pause;
}

/** `FILE_CHECK_BUSY`: the server checks other files and took nothing of this request, so it is sent again. */
function busyPause(client: FilesClient, refusal: FilesApiError, waits: Waits): number {
  const asked = refusal.retryAfter === undefined ? CHECK_BUSY_PAUSE_MS : refusal.retryAfter * 1000;
  const pause = client.pollMs ?? asked;
  waits.busyMs += pause;
  if (waits.busyMs > maxWaitOf(client)) throw refusal;
  return pause;
}

function pauseBeforeRetry(client: FilesClient, response: Response, refusal: FilesApiError, waits: Waits): number {
  if (response.status === 429 && refusal.code === 'RATE_LIMITED') return limitedPause(response, refusal, waits);
  if (refusal.code === 'FILE_CHECK_BUSY') return busyPause(client, refusal, waits);
  throw refusal;
}

/**
 * One request of the files API with the key; a refusal throws FilesApiError. The engine allows 120 batch and
 * whole-file requests a minute per account: a `429 RATE_LIMITED` is waited out and sent again, a bounded number of
 * times (the body is a buffer or a string, so it can be sent again). So is a request the server had no check thread
 * for.
 */
async function request(client: FilesClient, url: string, init: RequestInit): Promise<Response> {
  const waits: Waits = { limitedTries: 0, limitedMs: 0, busyMs: 0 };
  for (;;) {
    const response = await send(client, url, init);
    if (response.ok) return response;
    const refusal = await refusalOf(response);
    await sleep(pauseBeforeRetry(client, response, refusal, waits));
  }
}

/** One request whose answer is JSON. */
export async function call(client: FilesClient, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  return answerOf(await request(client, url, init));
}

const CHECK_STATUSES = new Set(['present', 'missing', 'verifying', 'unverified', 'refused']);

const fitsBlob = (answer: CheckAnswer, blob: BlobId): boolean =>
  answer !== null &&
  typeof answer === 'object' &&
  answer.sha256 === blob.sha256 &&
  CHECK_STATUSES.has(answer.status) &&
  (answer.status !== 'refused' || typeof answer.code === 'string');

async function checkGroup(client: FilesClient, blobs: readonly BlobId[]): Promise<CheckAnswer[]> {
  const objects = blobs.map(({ sha256, bytes, ext }) => ({ sha256, bytes, ext }));
  const body = JSON.stringify({ operation: 'check', objects });
  const headers = { 'content-type': 'application/json' };
  const answer = await call(client, `${filesUrl(client)}/batch`, { method: 'POST', headers, body });
  const answers = answer.objects;
  const fits = Array.isArray(answers) && answers.length === blobs.length;
  if (!fits || !answers.every((each, index) => fitsBlob(each as CheckAnswer, blobs[index] as BlobId))) {
    throw unexpectedAnswer(200, 'without one answer of a known shape per file, about that file');
  }
  return answers as CheckAnswer[];
}

/** What the site's store has of each blob, in order (see CheckAnswer). Nothing is begun. */
export async function checkBlobs(client: FilesClient, blobs: readonly BlobId[]): Promise<CheckAnswer[]> {
  // An empty list asks nothing (the API takes 1 to 1000 objects).
  const answers: CheckAnswer[] = [];
  for (let at = 0; at < blobs.length; at += MAX_BATCH_OBJECTS) {
    answers.push(...(await checkGroup(client, blobs.slice(at, at + MAX_BATCH_OBJECTS))));
  }
  return answers;
}

/** The stored file's bytes as a stream (the caller checks their SHA-256 before it keeps them). */
export async function downloadBlob(client: FilesClient, blob: BlobId): Promise<Readable> {
  const response = await request(client, `${filesUrl(client)}/${blob.sha256}.${blob.ext}`, {});
  if (response.body === null) throw unexpectedAnswer(response.status, 'without the bytes of the file');
  return Readable.fromWeb(response.body as never);
}

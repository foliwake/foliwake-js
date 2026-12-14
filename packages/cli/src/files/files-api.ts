// The engine's files API as a push from a project folder uses it (file-layer §6.1, slices 4c and 4d; the engine's
// docs/contracts/files-api.md): one request with the sign-in key, and the `check` batch (what the site's store has;
// nothing begun). Ported from the engine's src/files/upload/client.ts (`call`, `ownUrl`) and
// src/files/local/server-files.ts (`checkBlobs`), which this package cannot import. Keep them in step.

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
}

/** A refusal of the server: its HTTP status, code and message, and the part to send next where it says one. */
export class FilesApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string,
    readonly nextPart?: number,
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

/** One answer of a `check` batch. */
export type CheckAnswer =
  | { sha256: string; status: 'present' | 'missing' }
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
      'and preview again (files stored so far stay stored).',
  );

/**
 * One request of the files API with the key; a refusal throws FilesApiError. The engine allows 120 batch and
 * whole-file requests a minute per account: a `429 RATE_LIMITED` is waited out and sent again, a bounded number of
 * times (the body is a buffer or a string, so it can be sent again).
 */
export async function call(client: FilesClient, url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let waited = 0;
  for (let tryIndex = 0; ; tryIndex++) {
    const response = await send(client, url, init);
    const body = await answerOf(response);
    if (response.ok) return body;
    const error = (body.error ?? {}) as { code?: string; message?: string; nextPart?: number };
    const code = error.code ?? 'HTTP_ERROR';
    const pause = pauseOf(response, tryIndex);
    const retryable = response.status === 429 && code === 'RATE_LIMITED';
    if (retryable && tryIndex + 1 < RATE_LIMIT_TRIES && waited + pause <= RATE_LIMIT_WAIT_MS) {
      waited += pause;
      await sleep(pause);
      continue;
    }
    if (retryable) throw rateLimited(error.message ?? '');
    throw new FilesApiError(response.status, code, error.message ?? '', error.nextPart);
  }
}

const CHECK_STATUSES = new Set(['present', 'missing', 'refused']);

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

/** What the site's store has of each blob, in order: `present`, `missing` or `refused`. Nothing is begun. */
export async function checkBlobs(client: FilesClient, blobs: readonly BlobId[]): Promise<CheckAnswer[]> {
  // An empty list asks nothing (the API takes 1 to 1000 objects).
  const answers: CheckAnswer[] = [];
  for (let at = 0; at < blobs.length; at += MAX_BATCH_OBJECTS) {
    answers.push(...(await checkGroup(client, blobs.slice(at, at + MAX_BATCH_OBJECTS))));
  }
  return answers;
}

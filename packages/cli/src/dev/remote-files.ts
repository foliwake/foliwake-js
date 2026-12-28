// The files of the deployed site that are no images, in `foliwake dev --remote`: recordings, tables, map layers,
// indexed files and files that are only downloaded (`/media/<sha256>.<ext>`). Each is passed on as it comes, whatever
// its size: the browser's range and ETag go to the site when they have the one form a player sends, and what the site
// answers about the bytes (status, length, range, ETag) comes back. The type and the policy of a kind are this
// package's own (data-files.ts), never what the site said, so no answer is shown or run that should only be
// downloaded. An answer that does not fit the request is not passed on (remote-file-checks.ts). Ported from the
// engine's src/server/remote-dev-files.ts (foliwake/foliwake), which this package cannot import. Keep them in step.
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { normalizedByteRange } from './byte-ranges.js';
import { PARTS_ONLY_REFUSAL, filePolicy, fileTypeOf } from './data-files.js';
import { BASE_HEADERS, NotFound } from './local-code.js';
import { errorReason, readLimited } from './remote-fetch.js';
import {
  type AskedFile,
  type CheckedAnswer,
  type Fitting,
  SHA256_ETAG,
  checkedAnswer,
  ofLength,
} from './remote-file-checks.js';
import { REDIRECT_STATUSES, REMOTE_MEDIA_CACHE, remoteUrl } from './remote-routes.js';
import { type IdleWatch, watchedPieces } from './watched-pieces.js';

const matching = (value: unknown, form: RegExp): string | null =>
  typeof value === 'string' && form.test(value) ? value : null;

/**
 * What of a browser's request is told to the site: one range and an ETag. Any other range is no range to an origin
 * either, and the whole file is asked for; so is a range whose `If-Range` is of another form, and one of a HEAD.
 */
export function askedOf({ method, headers }: Pick<IncomingMessage, 'method' | 'headers'>): AskedFile {
  const ifRange = matching(headers['if-range'], SHA256_ETAG);
  const ifNoneMatch = matching(headers['if-none-match'], SHA256_ETAG);
  const isRangeSure = method !== 'HEAD' && (headers['if-range'] === undefined || ifRange !== null);
  const range = isRangeSure ? normalizedByteRange(headers.range) : null;
  return {
    method: method === 'HEAD' ? 'HEAD' : 'GET',
    headers: {
      'Accept-Encoding': 'identity', // the length and the range are those of the file itself
      ...(range === null ? {} : { Range: range }),
      ...(range === null || ifRange === null ? {} : { 'If-Range': ifRange }),
      ...(ifNoneMatch === null ? {} : { 'If-None-Match': ifNoneMatch }),
    },
  };
}

/** The answers about the file; any other is a refusal. */
const ABOUT_THE_FILE = new Set([200, 206, 304, 416]);

function headersOfTheBytes({ headers }: Response, { length, contentRange }: Fitting): OutgoingHttpHeaders {
  const etag = matching(headers.get('etag'), SHA256_ETAG);
  return {
    ...(length === null ? {} : { 'Content-Length': length }),
    ...(contentRange === null ? {} : { 'Content-Range': contentRange }),
    ...(headers.get('accept-ranges') === 'bytes' ? { 'Accept-Ranges': 'bytes' } : {}),
    ...(etag === null ? {} : { ETag: etag }),
  };
}

/** A refusal of a range is kept nowhere, and neither is what the site itself lets nobody keep. */
function cachingOf({ status, headers }: Response): string {
  const isKept = status !== 416 && !/\bno-store\b/i.test(headers.get('cache-control') ?? '');
  return isKept ? REMOTE_MEDIA_CACHE : 'no-store';
}

const extensionOf = (path: string): string => path.slice(path.lastIndexOf('.'));
const sha256Of = (path: string): string => path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'));

function answerHeaders(path: string, response: Response, fitting: Fitting, channel: string): OutgoingHttpHeaders {
  return {
    ...BASE_HEADERS,
    ...headersOfTheBytes(response, fitting),
    'Cache-Control': cachingOf(response),
    'X-Foliwake-Remote': channel,
    ...filePolicy(extensionOf(path), response.status),
  };
}

/** The type the site gave a file when it is not that of its extension: then something else than the file came. */
function otherType(path: string, { status, headers }: Response): string | null {
  if (status !== 200 && status !== 206) return null;
  const essence = (type: string) => type.split(';', 1)[0].trim().toLowerCase();
  const declared = essence(headers.get('content-type') ?? '');
  return declared === '' || declared === essence(fileTypeOf(extensionOf(path))) ? null : declared;
}

/** The answer compared with the request, by its type and by what it says of the bytes. */
function checkedFile(path: string, asked: AskedFile, response: Response): CheckedAnswer {
  const declared = otherType(path, response);
  if (declared !== null) return { why: `it sent ${declared} for a ${extensionOf(path)} file` };
  return checkedAnswer(asked, { sha256: sha256Of(path), extension: extensionOf(path) }, response);
}

/** Whether a 403 is the answer of a site that sends a large file in parts only, and no refused sign-in. */
async function isPartsRefusal(response: Response): Promise<boolean> {
  if (response.status !== 403 || !response.headers.get('content-type')?.startsWith('text/plain')) return false;
  const text = await readLimited(response, PARTS_ONLY_REFUSAL.length).catch(() => null);
  return text?.toString('utf8') === PARTS_ONLY_REFUSAL;
}

const letGo = (response: Response): void => void response.body?.cancel().catch(() => {});

type Method = string | undefined;

/** What this needs of the server (remote-dev.ts). */
export interface FileSteps {
  channel: string;
  origin: string;
  say(text: string): void;
  fetchFile(url: URL, req: IncomingMessage, asked: AskedFile, signal: AbortSignal): Promise<Response>;
  dropCancelled(res: ServerResponse): void;
  send(res: ServerResponse, status: number, headers: OutgoingHttpHeaders, body: string, method: Method): void;
  sendText(res: ServerResponse, status: number, text: string, method: Method): void;
  redirect(res: ServerResponse, response: Response, url: URL, method: Method, kind: 'media'): void;
  refuseMedia(res: ServerResponse, response: Response, path: string, method: Method): void;
}

/** How one request waits for the site; `cancelled`: the browser left, or the server stops. */
export interface Waiting {
  watch: IdleWatch;
  cancelled: () => boolean;
}

export type ServeFile = (req: IncomingMessage, res: ServerResponse, path: string, wait: Waiting) => Promise<void>;

export function remoteFiles(steps: FileSteps): ServeFile {
  const { channel, origin, say, dropCancelled, send, sendText } = steps;

  /** The pieces of a body. A failure is told here, while it is still known that the browser did not cause it. */
  async function* bodyPieces(path: string, body: ReadableStream<Uint8Array>, length: number | null, wait: Waiting) {
    try {
      yield* ofLength(watchedPieces(body, wait.watch), length);
    } catch (error) {
      if (!wait.cancelled()) say(`${channel} at ${origin}: ${path} was cut off: ${errorReason(error)}`);
      throw error;
    }
  }

  function refuseUnfit(res: ServerResponse, path: string, response: Response, why: string, method: Method): void {
    letGo(response);
    const text = `${channel} at ${origin} did not answer for ${path} as it should: ${why}`;
    say(text);
    sendText(res, 502, `${text}.\n`, method);
  }

  /** Passes the answer on; a body that ends early ends the answer early, so nobody takes it for the whole. */
  async function answerFile(res: ServerResponse, path: string, response: Response, asked: AskedFile, wait: Waiting) {
    const { method } = asked;
    const { status, body } = response;
    const checked = checkedFile(path, asked, response);
    if (checked.why !== null) return refuseUnfit(res, path, response, checked.why, method);
    const headers = answerHeaders(path, response, checked, channel);
    const hasBody = method === 'GET' && (status === 200 || status === 206);
    if (!hasBody || body === null) {
      letGo(response);
      return send(res, status, headers, '', method);
    }
    res.writeHead(status, headers);
    const pieces = Readable.from(bodyPieces(path, body, checked.length, wait), { objectMode: false });
    await pipeline(pieces, res).catch(() => dropCancelled(res));
  }

  return async (req, res, path, wait) => {
    const { watch, cancelled } = wait;
    const url = remoteUrl(origin, path, '');
    if (url === null) throw new NotFound();
    const asked = askedOf(req);
    const { method } = asked;
    let response: Response;
    try {
      response = await watch.during(() => steps.fetchFile(url, req, asked, watch.signal));
    } catch (error) {
      if (cancelled()) return dropCancelled(res);
      say(`${channel} unavailable at ${origin} for ${path}: ${errorReason(error)}`);
      return sendText(res, 502, `${channel} unavailable at ${origin}: ${errorReason(error)}.\n`, method);
    }
    if (REDIRECT_STATUSES.has(response.status)) return steps.redirect(res, response, url, method, 'media');
    if (ABOUT_THE_FILE.has(response.status)) return answerFile(res, path, response, asked, wait);
    const isOfParts = await watch.during(() => isPartsRefusal(response)).catch(() => false);
    if (cancelled()) return dropCancelled(res);
    if (isOfParts) return sendText(res, 403, PARTS_ONLY_REFUSAL, method);
    return steps.refuseMedia(res, response, path, method);
  };
}

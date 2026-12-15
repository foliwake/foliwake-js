// Requests of the reader: one bounded byte range, or one whole file of a bounded size. The answer is checked
// before its body is read, and the body is read as a stream that stops at the first byte too many.
import { IndexedFileError } from './errors.js';

/** The running totals behind `file.stats`. */
export interface Counters {
  requests: number;
  bytes: number;
  cacheHits: number;
  aborted: number;
}

export interface RequestContext {
  url: string;
  counters: Counters;
  signal: AbortSignal | undefined;
}

export interface RangeAnswer {
  bytes: Uint8Array;
  /** The size of the whole file, as the server states it. */
  total: number;
}

const CONTENT_RANGE = /^bytes ([0-9]{1,16})-([0-9]{1,16})\/([0-9]{1,16})$/;

function rangeRefused(message: string): IndexedFileError {
  return new IndexedFileError('RANGE_NOT_SUPPORTED', message);
}

function httpError(response: Response): IndexedFileError {
  return new IndexedFileError('HTTP', `the server answered ${response.status}`, { status: response.status });
}

/** The size of the file, when `response` is exactly the answer to `bytes=first-last`. */
function checkedTotal(response: Response, first: number, last: number): number {
  if (!response.ok) throw httpError(response);
  if (response.status !== 206) throw rangeRefused(`the server ignored the range (status ${response.status})`);
  if (response.headers.has('Content-Encoding')) throw rangeRefused('a range answer has a Content-Encoding');
  const match = CONTENT_RANGE.exec(response.headers.get('Content-Range') ?? '');
  if (match === null) throw rangeRefused('a range answer has no readable Content-Range');
  const [start, end, total] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (!Number.isSafeInteger(total)) throw rangeRefused('Content-Range states an impossible size');
  if (start !== first || end !== Math.min(last, total - 1)) throw rangeRefused('Content-Range is not the range asked');
  return total;
}

/** Calls `take` with each chunk of the body; whatever `take` throws cancels the rest. */
async function readChunks(response: Response, counters: Counters, take: (chunk: Uint8Array) => void): Promise<void> {
  if (response.body === null) return;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      counters.bytes += value.length;
      take(value);
    }
  } catch (error) {
    reader.cancel().catch(() => undefined);
    throw error;
  }
}

/** The body, which must hold exactly `length` bytes. */
async function readExactly(response: Response, length: number, counters: Counters): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let at = 0;
  await readChunks(response, counters, (chunk) => {
    if (at + chunk.length > length) throw rangeRefused('a range answer has more bytes than its range');
    out.set(chunk, at);
    at += chunk.length;
  });
  if (at < length) throw rangeRefused('a range answer has fewer bytes than its range');
  return out;
}

/** The body, which may hold at most `max` bytes. */
async function readAtMost(response: Response, max: number, counters: Counters): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  await readChunks(response, counters, (chunk) => {
    length += chunk.length;
    if (length > max) throw tooLarge(max);
    chunks.push(chunk);
  });
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function tooLarge(max: number): IndexedFileError {
  return new IndexedFileError('TOO_LARGE', `the file is larger than ${max} bytes (maxWholeBytes)`);
}

/** A refused answer's body is not read: cancelling it frees the connection. */
function discard(response: Response): void {
  response.body?.cancel().catch(() => undefined);
}

/** Sends one request and reads its answer; counts it, and tells an abort from a failure. */
async function request<T>(
  context: RequestContext,
  headers: Record<string, string>,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const { url, counters, signal } = context;
  signal?.throwIfAborted();
  counters.requests += 1;
  try {
    return await read(await fetch(url, { headers, signal: signal ?? null }));
  } catch (error) {
    if (signal?.aborted) {
      counters.aborted += 1;
      throw signal.reason;
    }
    if (error instanceof IndexedFileError) throw error;
    throw new IndexedFileError('HTTP', 'the request failed', { cause: error });
  }
}

/** Runs the checks of an answer; a refused one is discarded. */
function checked<T>(response: Response, check: () => T): T {
  try {
    return check();
  } catch (error) {
    discard(response);
    throw error;
  }
}

/** The bytes `first` to `last`, both inclusive; fewer only when the file ends before `last`. */
export function fetchRange(context: RequestContext, first: number, last: number): Promise<RangeAnswer> {
  return request(context, { Range: `bytes=${first}-${last}` }, async (response) => {
    const total = checked(response, () => checkedTotal(response, first, last));
    const length = Math.min(last, total - 1) - first + 1;
    return { bytes: await readExactly(response, length, context.counters), total };
  });
}

function checkWhole(response: Response, max: number): void {
  if (response.status !== 200) throw httpError(response);
  const length = Number(response.headers.get('Content-Length') ?? 0);
  // The length of an encoded body is not the file's; the count while reading decides then.
  if (length > max && !response.headers.has('Content-Encoding')) throw tooLarge(max);
}

/** The whole file with one plain GET; refused as soon as it is known to pass `max` bytes. */
export function fetchWhole(context: RequestContext, max: number): Promise<Uint8Array> {
  return request(context, {}, (response) => {
    checked(response, () => checkWhole(response, max));
    return readAtMost(response, max, context.counters);
  });
}

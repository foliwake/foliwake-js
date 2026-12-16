// Requests of the reader: one bounded byte range, one slice, or one whole file of a bounded size. The answer is checked
// before its body is read, and the body is read as a stream that stops at the first byte too many.
import { IndexedFileError } from './errors.js';
import { type Slice, sliceAddress } from './slices.js';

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

/** Which file an address answered: every later answer must be of the same one. */
export interface FileIdentity {
  /** The address to read from, after the redirects of the opening. */
  url: string;
  /** The size of the whole file. */
  size: number;
  /** The file's strong `ETag`; null when the server sends none, or only a weak one. */
  etag: string | null;
}

export interface OpenedHead {
  bytes: Uint8Array;
  file: FileIdentity;
  /** The address the file's slices begin with; null when the server offers none this reader can use. */
  slices: string | null;
}

/** Why a slice was not accepted. It is caught inside the reader, which reads the range instead. */
export class SliceRefusal extends IndexedFileError {
  constructor(readonly reason: 'status' | 'encoding' | 'length') {
    super('RANGE_NOT_SUPPORTED', `a slice was refused for its ${reason}`);
  }
}

const CONTENT_RANGE = /^bytes ([0-9]{1,16})-([0-9]{1,16})\/([0-9]{1,16})$/;
const STRONG_ETAG = /^"[^"]*"$/;

function rangeRefused(message: string): IndexedFileError {
  return new IndexedFileError('RANGE_NOT_SUPPORTED', message);
}

function fileChanged(message: string): IndexedFileError {
  return new IndexedFileError('FILE_CHANGED', message);
}

/** An answer with another status; a redirect that was not followed has none a page may read (0). */
function httpError(response: Response): IndexedFileError {
  if (response.status === 0) return new IndexedFileError('HTTP', 'the address of the open file now redirects');
  return new IndexedFileError('HTTP', `the server answered ${response.status}`, { status: response.status });
}

function strongEtag(response: Response): string | null {
  const etag = response.headers.get('ETag');
  return etag !== null && STRONG_ETAG.test(etag) ? etag : null;
}

interface StatedRange {
  first: number;
  last: number;
  total: number;
}

/** The range a `206` states, when it is one that can exist. */
function statedRange(response: Response): StatedRange {
  if (!response.ok) throw httpError(response);
  if (response.status !== 206) throw rangeRefused(`the server ignored the range (status ${response.status})`);
  if (response.headers.has('Content-Encoding')) throw rangeRefused('a range answer has a Content-Encoding');
  const match = CONTENT_RANGE.exec(response.headers.get('Content-Range') ?? '');
  if (match === null) throw rangeRefused('a range answer has no readable Content-Range');
  const [first, last, total] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const isPossible = Number.isSafeInteger(total) && first <= last && last < total;
  if (!isPossible) throw rangeRefused('Content-Range states an impossible range');
  return { first, last, total };
}

/** Checks that the answer is the range asked and states no other length; returns how many bytes it holds. */
function checkedLength(response: Response, stated: StatedRange, first: number, last: number): number {
  const isAsked = stated.first === first && stated.last === Math.min(last, stated.total - 1);
  if (!isAsked) throw rangeRefused('Content-Range is not the range asked');
  const length = stated.last - stated.first + 1;
  const header = response.headers.get('Content-Length');
  if (header !== null && Number(header) !== length) throw rangeRefused('Content-Length does not match Content-Range');
  return length;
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

/** The body, which must hold exactly `length` bytes; `refused` makes the error of another number. */
async function readExactly(
  response: Response,
  length: number,
  counters: Counters,
  refused = rangeRefused,
): Promise<Uint8Array> {
  const out = new Uint8Array(length);
  let at = 0;
  await readChunks(response, counters, (chunk) => {
    if (at + chunk.length > length) throw refused('a range answer has more bytes than its range');
    out.set(chunk, at);
    at += chunk.length;
  });
  if (at < length) throw refused('a range answer has fewer bytes than its range');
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
  init: RequestInit,
  read: (response: Response) => Promise<T>,
): Promise<T> {
  const { url, counters, signal } = context;
  signal?.throwIfAborted();
  counters.requests += 1;
  try {
    return await read(await fetch(url, { ...init, signal: signal ?? null }));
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

/**
 * A range request. It goes past the browser's HTTP cache: Chrome joins ranges of one address there, and can give the
 * bytes of a new answer under the stored headers of an older one, which would hide that the file changed.
 */
function rangeInit(first: number, last: number): RequestInit {
  return { headers: { Range: `bytes=${first}-${last}` }, cache: 'no-store' };
}

/** The address that answered, after redirects; a service worker's own answer may name none. */
function answeredBy(response: Response, asked: string): string {
  return response.url === '' ? asked : response.url;
}

/** Opens a file: its first `length` bytes (fewer when it is shorter), and which file it is. */
export function fetchHead(context: RequestContext, length: number): Promise<OpenedHead> {
  return request(context, rangeInit(0, length - 1), async (response) => {
    const { size, expected } = checked(response, () => {
      const stated = statedRange(response);
      return { size: stated.total, expected: checkedLength(response, stated, 0, length - 1) };
    });
    const file = { url: answeredBy(response, context.url), size, etag: strongEtag(response) };
    const slices = sliceAddress(file, response.headers.get('X-Foliwake-Slices'));
    return { bytes: await readExactly(response, expected, context.counters), file, slices };
  });
}

/** Refuses an answer of another file. Asked inside the file as it was opened, so a `416` means it is shorter now. */
function checkSameFile(response: Response, file: FileIdentity): void {
  if (response.status === 416) throw fileChanged('the file is shorter than when it was opened');
  const { total } = statedRange(response);
  if (total !== file.size) throw fileChanged('the file has another size than when it was opened');
  if (file.etag !== null && strongEtag(response) !== file.etag) {
    throw fileChanged('the file has another ETag than when it was opened');
  }
}

/** The bytes `first` to `last`, both inclusive, of the file that was opened. */
export function fetchRange(
  file: FileIdentity,
  counters: Counters,
  signal: AbortSignal,
  [first, last]: readonly [number, number],
): Promise<Uint8Array> {
  const init: RequestInit = { ...rangeInit(first, last), redirect: 'manual' };
  return request({ url: file.url, counters, signal }, init, (response) => {
    const length = checked(response, () => {
      checkSameFile(response, file);
      return checkedLength(response, statedRange(response), first, last);
    });
    return readExactly(response, length, counters);
  });
}

/** Refuses an answer that is not a slice of `length` bytes. A redirect that was not followed has another status. */
function checkSlice(response: Response, length: number): void {
  if (response.status !== 200) throw new SliceRefusal('status');
  if (response.headers.has('Content-Encoding')) throw new SliceRefusal('encoding');
  const stated = response.headers.get('Content-Length');
  if (stated !== null && Number(stated) !== length) throw new SliceRefusal('length');
}

/** One slice with a plain GET: from the browser's cache when it has it, past it with `reload`. */
function fetchSlice(slice: Slice, counters: Counters, signal: AbortSignal, cache: RequestCache): Promise<Uint8Array> {
  return request({ url: slice.url, counters, signal }, { cache, redirect: 'manual' }, (response) => {
    checked(response, () => checkSlice(response, slice.length));
    return readExactly(response, slice.length, counters, () => new SliceRefusal('length'));
  });
}

/** The bodies of these slices, asked together. The first failure ends them all. */
export async function fetchSlices(
  slices: readonly Slice[],
  counters: Counters,
  signal: AbortSignal,
  cache: RequestCache = 'default',
): Promise<Uint8Array[]> {
  signal.throwIfAborted();
  const together = new AbortController();
  const abort = () => together.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return await Promise.all(slices.map((slice) => fetchSlice(slice, counters, together.signal, cache)));
  } catch (error) {
    together.abort();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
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

// A local HTTP server of one large indexed file at its content address, as a Foliwake site serves it: ranges from the
// file's own address, with the offer of slices, and the slices at theirs. It records every request, and can lie.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

import { openFile } from '../../packages/client/dist/indexed-file/format/open.js';
import { until } from './until.js';

export const SLICE = 16_384;

const TEXT = { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' };
const refusal = (status) => ({ status, headers: TEXT, body: Buffer.from('no') });

const withBody = (change) => (answer) => ({ ...answer, body: change(Buffer.from(answer.body)) });
const withHeader = (name, value) => (answer) => ({ ...answer, headers: { ...answer.headers, [name]: value } });

/** Ways to answer a slice wrongly, and the reason the reader gives for each. */
export const SLICE_LIES = {
  notFound: ['status', () => refusal(404)],
  unavailable: ['status', () => refusal(503)],
  partial: ['status', (answer) => ({ ...answer, status: 206 })],
  redirected: ['status', (answer, n) => ({ status: 302, headers: { Location: `/moved/${n}.bin` }, body: '' })],
  encoded: ['encoding', withHeader('Content-Encoding', 'identity')],
  short: ['length', withBody((body) => body.subarray(0, -1))],
  long: ['length', withBody((body) => Buffer.concat([body, Buffer.from([0])]))],
  otherLength: ['length', (answer) => withHeader('Content-Length', String(answer.body.length + 1))(answer)],
  damaged: ['damaged', withBody((body) => body.map((byte) => byte ^ 0xff))],
};

function rangeAnswer({ file, hash, etag, offer }, header) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(header ?? '');
  if (match === null) return refusal(403);
  const first = Number(match[1]);
  const last = Math.min(Number(match[2]), file.length - 1);
  const headers = {
    'Content-Range': `bytes ${first}-${last}/${file.length}`,
    'Cache-Control': 'no-store',
    ...(etag !== null && { ETag: etag ?? `"${hash}"` }),
    ...(offer !== null && { 'X-Foliwake-Slices': offer }),
  };
  return { status: 206, headers, body: file.subarray(first, last + 1) };
}

function sliceAnswer({ file, offer }, n) {
  if (offer === null || n >= Math.ceil(file.length / SLICE)) return refusal(404);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'public, max-age=31536000, immutable, no-transform',
    'X-Content-Type-Options': 'nosniff',
  };
  return { status: 200, headers, body: file.subarray(n * SLICE, (n + 1) * SLICE) };
}

/** What a request asks for: `{ kind, n, isReload }` for a slice, `{ kind, first, last }` for a range. */
function asked(request, state) {
  const [pathname, query] = request.url.split('?');
  const slice = /^(.*)\/slice\/16k\/(0|[1-9][0-9]*)\.bin$/.exec(pathname);
  if (slice !== null && slice[1] === state.path && query === undefined) {
    const isReload = request.headers['cache-control'] === 'no-cache';
    return { kind: 'slice', n: Number(slice[2]), isReload, headers: request.headers };
  }
  const [first, last] = (request.headers.range ?? '').replace('bytes=', '').split('-').map(Number);
  return { kind: 'range', first, last, path: request.url };
}

function answerTo(request, entry, state) {
  if (entry.kind === 'range') {
    const answer = rangeAnswer(state, request.headers.range);
    return state.rangeLie === null ? answer : state.rangeLie(answer, entry);
  }
  const answer = sliceAnswer(state, entry.n);
  return state.lie === null ? answer : state.lie(answer, entry.n, entry);
}

/**
 * Sends an answer in chunks, without a Content-Length unless a lie states one, so the reader has only the bytes. A lie
 * may also `drop` the connection, or make the body wait for a promise (`after`) behind its first byte.
 */
async function send(response, answer) {
  if (answer.drop) {
    response.destroy();
    return;
  }
  response.writeHead(answer.status, answer.headers);
  if (answer.after !== undefined) {
    response.write(answer.body.subarray(0, 1));
    await answer.after;
    answer.body = answer.body.subarray(1);
  }
  if (!response.destroyed) response.end(answer.body);
}

/**
 * Starts a server. While it runs a test may set `offer` (null: none, as a server without slices), `etag` (undefined:
 * the right one, null: none), `lie(answer, n, entry)` for slices, `rangeLie(answer, entry)`, and `gate`, a promise
 * every answer waits for. `requests` lists what was asked, `peak` is the most slice requests open at once, `closed`
 * counts the answers the reader left. `pages` maps other paths to `{ status, headers, body }`.
 */
export async function startSliceServer(file, pages = new Map()) {
  const hash = createHash('sha256').update(file).digest('hex');
  const path = `/site/media/${hash}.fwix`;
  const state = { file, hash, path, offer: '16k', etag: undefined, lie: null, rangeLie: null, gate: null };
  Object.assign(state, { requests: [], open: 0, peak: 0, closed: 0 });
  const server = createServer(async (request, response) => {
    const page = pages.get(request.url);
    if (page !== undefined) {
      response.writeHead(page.status ?? 200, page.headers).end(page.body);
      return;
    }
    const entry = asked(request, state);
    const weight = entry.kind === 'slice' ? 1 : 0;
    state.requests.push(entry);
    state.open += weight;
    state.peak = Math.max(state.peak, state.open);
    response.on('close', () => {
      state.open -= weight;
      if (!response.writableFinished) state.closed += 1;
    });
    await state.gate;
    if (!response.destroyed) send(response, answerTo(request, entry, state));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.origin = `http://127.0.0.1:${server.address().port}`;
  state.url = `${state.origin}${path}`;
  /** Waits until this many requests have come and none is open: what goes on behind an answer is over. */
  state.idle = (count) =>
    until(() => state.requests.length >= count && state.open === 0, `${count} requests, none of a slice open`);
  state.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return state;
}

/** Runs `use` against a server of `file` and always closes it. */
export async function withSliceServer(file, use, pages) {
  const server = await startSliceServer(file, pages);
  try {
    return await use(server);
  } finally {
    await server.close();
  }
}

/** The blocks of a file of one level, or the leaf pages of one of two: `{ offset, size }`, in order. */
export async function partsOf(file) {
  const read = async (offset, length) => file.subarray(offset, offset + length);
  const { blocks, leaves } = await openFile({ size: file.length, read });
  return [...blocks, ...leaves].map(({ entry, offset }) => ({ offset, size: entry.size }));
}

/** The slices of a part, and what they cost to ask for. */
export function slicesOf(file, { offset, size }) {
  const first = Math.floor(offset / SLICE);
  const last = Math.floor((offset + size - 1) / SLICE);
  const numbers = first === last ? [first] : [first, last];
  const bytes = numbers.reduce((sum, n) => sum + Math.min(SLICE, file.length - n * SLICE), 0);
  return { numbers, requests: numbers.length, bytes };
}

/** What the requests of a server asked for, in bytes. */
export function bytesAsked({ file }, requests) {
  const sliceBytes = (n) => Math.min(SLICE, file.length - n * SLICE);
  const length = ({ kind, n, first, last }) => (kind === 'slice' ? sliceBytes(n) : last - first + 1);
  return requests.reduce((sum, entry) => sum + length(entry), 0);
}

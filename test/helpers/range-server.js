// A local HTTP server of one file for the indexed file reader: correct byte ranges by default, under the rule large
// files are served with (one range with both ends, at most 2 MiB, anything else 403), or misbehaving in a named way.
import { createServer } from 'node:http';

const MAX_RANGE = 2 * 1024 * 1024;

/** The answer to a correct range request, as a plain object a misbehaviour may change. */
function rangeAnswer(file, first, last) {
  const end = Math.min(last, file.length - 1);
  return {
    status: 206,
    headers: { 'Content-Range': `bytes ${first}-${end}/${file.length}` },
    body: file.subarray(first, end + 1),
  };
}

/** Ways to answer a range wrongly: each changes the correct answer. */
export const MISBEHAVIOUR = {
  ignoresRange: (answer, file) => ({ status: 200, headers: {}, body: file }),
  wrongStatus: (answer) => ({ ...answer, status: 200 }),
  laterStart: (answer, file, [first, last]) => ({
    ...answer,
    headers: { 'Content-Range': `bytes ${first + 1}-${last}/${file.length}` },
  }),
  noContentRange: (answer) => ({ ...answer, headers: {} }),
  shiftedRange: (answer, file, [first, last]) => ({
    ...answer,
    headers: { 'Content-Range': `bytes ${first + 1}-${last + 1}/${file.length + 1}` },
  }),
  unknownTotal: (answer, file, [first, last]) => ({
    ...answer,
    headers: { 'Content-Range': `bytes ${first}-${last}/*` },
  }),
  otherTotal: (answer, file, [first, last]) => ({
    ...answer,
    headers: { 'Content-Range': `bytes ${first}-${last}/${file.length + 1}` },
  }),
  contentEncoding: (answer) => ({ ...answer, headers: { ...answer.headers, 'Content-Encoding': 'identity' } }),
  shortBody: (answer) => ({ ...answer, body: answer.body.subarray(0, -1) }),
  emptyBody: (answer) => ({ ...answer, body: Buffer.alloc(0) }),
  longBody: (answer) => ({ ...answer, body: Buffer.concat([answer.body, Buffer.from([0])]) }),
  endlessBody: (answer) => ({ ...answer, endless: true }),
  notFound: () => ({ status: 404, headers: {}, body: Buffer.from('no') }),
  brokenServer: () => ({ status: 503, headers: {}, body: Buffer.from('no') }),
  noContent: () => ({ status: 204, headers: {}, body: Buffer.alloc(0) }),
  dropsConnection: () => ({ drop: true }),
};

/** Sends the body without a Content-Length, so the client has only the bytes to judge by. */
function send(response, answer, state) {
  if (answer.drop) {
    response.destroy();
    return;
  }
  response.writeHead(answer.status, answer.headers);
  if (!answer.endless) {
    response.end(answer.body);
    return;
  }
  const chunk = Buffer.alloc(65_536);
  const more = () => {
    if (response.destroyed) return;
    state.endlessBytes += chunk.length;
    response.write(chunk, () => setImmediate(more));
  };
  more();
}

function answerTo(request, state) {
  const { file } = state;
  const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
  if (match === null) {
    return state.servesWhole
      ? { status: 200, headers: state.wholeHeaders, body: file }
      : { status: 403, headers: {}, body: Buffer.from('ranges only') };
  }
  const range = [Number(match[1]), Number(match[2])];
  if (range[1] - range[0] + 1 > MAX_RANGE) return { status: 403, headers: {}, body: Buffer.from('too long') };
  const answer = rangeAnswer(file, ...range);
  const misbehaves = state.misbehaviour !== null && state.requests.length > state.goodRequests;
  return misbehaves ? state.misbehaviour(answer, file, range) : answer;
}

/**
 * Starts a server. Its state can be changed while it runs: `misbehaviour` (after `goodRequests` correct answers),
 * `servesWhole`, and `gate`, a promise every answer waits for. `requests` lists the Range headers received.
 * `pages` maps other paths to `{ headers, body }`, for a page that reads the file.
 */
export async function startRangeServer(file, pages = new Map()) {
  const state = {
    file,
    requests: [],
    closed: 0,
    misbehaviour: null,
    goodRequests: 0,
    servesWhole: false,
    wholeHeaders: {},
    gate: null,
    endlessBytes: 0,
  };
  const server = createServer(async (request, response) => {
    const page = pages.get(request.url);
    if (page !== undefined) {
      response.writeHead(200, page.headers).end(page.body);
      return;
    }
    state.requests.push(request.headers.range ?? null);
    const answer = answerTo(request, state);
    response.on('close', () => {
      if (!response.writableFinished) state.closed += 1;
    });
    await state.gate;
    if (!response.destroyed) send(response, answer, state);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.origin = `http://127.0.0.1:${server.address().port}`;
  state.url = `${state.origin}/data.fwix`;
  state.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return state;
}

/** Runs `use` against a server of `file` and always closes it. */
export async function withServer(file, use) {
  const server = await startRangeServer(file);
  try {
    return await use(server);
  } finally {
    await server.close();
  }
}

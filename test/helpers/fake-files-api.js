// A fake server for the `foliwake asset` commands: the files API of one site (batch, whole-file PUT, upload sessions in
// parts that are resumed, download), and `sites.status` of core, which a refusal asks. Every request is recorded.
import { createHash } from 'node:crypto';
import http from 'node:http';

export const SITE = 'docs';
export const TOKEN = 'fwk_fake-files-token-0123456789';
export const PART_BYTES = 64 * 1024;

export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

const refusal = (code, message, more = {}) => ({ error: { code, message, ...more } });

async function bodyOf(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** A fresh state; a test changes it to play a server that refuses, checks for long or breaks off. */
const freshState = () => ({
  requests: [],
  /** `<sha256>.<ext>` → bytes. */
  stored: new Map(),
  /** session id → { key, bytes, parts } */
  sessions: new Map(),
  /** (request, body) → { status, body } answered instead, `destroy` to cut the connection, or undefined. */
  intercept: () => undefined,
  /** sha256 → answers of the batch (without sha256) given first, in order. */
  batchAnswers: new Map(),
  /** The answer of a completion when the file is not accepted at once. */
  completion: null,
  live: { site_release: 'sr_1' },
});

export async function startFilesApi() {
  const api = { state: freshState(), origin: '', reset: () => (api.state = freshState()) };
  const base = `/api/sites/${SITE}/files`;

  function sessionOf(object, key) {
    const open = [...api.state.sessions].find(([, session]) => session.key === key);
    if (open) return open;
    const id = `up_${api.state.sessions.size + 1}`;
    const session = { key, bytes: object.bytes, parts: [] };
    api.state.sessions.set(id, session);
    return [id, session];
  }

  function uploadAction(object, key) {
    if (object.bytes <= PART_BYTES) return { href: `${api.origin}${base}/${key}`, method: 'PUT' };
    const [id, session] = sessionOf(object, key);
    const parts = Math.ceil(object.bytes / PART_BYTES);
    const nextPart = session.parts.length + 1;
    return { href: `${api.origin}${base}/uploads/${id}`, partBytes: PART_BYTES, nextPart, parts };
  }

  function answerFor(object, operation) {
    const { sha256, ext } = object;
    const planned = api.state.batchAnswers.get(sha256)?.shift();
    if (planned) return { sha256, ...planned };
    const key = `${sha256}.${ext}`;
    if (api.state.stored.has(key)) return { sha256, status: 'present' };
    if (operation === 'check') return { sha256, status: 'missing' };
    return { sha256, status: 'missing', upload: uploadAction(object, key) };
  }

  function complete(session) {
    api.state.stored.set(session.key, Buffer.concat(session.parts));
    return api.state.completion ?? { status: 'present', created: true };
  }

  function answerSession(res, [id, part, isCompletion], body) {
    const session = api.state.sessions.get(id);
    if (part) session.parts.push(body);
    if (isCompletion) return sendJson(res, 200, complete(session));
    return sendJson(res, 200, { nextPart: session.parts.length + 1 });
  }

  function download(res, key) {
    const bytes = api.state.stored.get(key);
    if (!bytes) return sendJson(res, 404, refusal('FILE_NOT_STORED', 'The store does not hold this file.'));
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
    return res.end(bytes);
  }

  function answerFiles(req, res, pathname, body) {
    if (pathname === `${base}/batch`) {
      const { operation, objects } = JSON.parse(body.toString('utf8'));
      return sendJson(res, 200, { objects: objects.map((object) => answerFor(object, operation)) });
    }
    const session = /\/uploads\/(up_\d+)(?:\/parts\/(\d+)|\/(complete))?$/.exec(pathname);
    if (session) return answerSession(res, session.slice(1), body);
    const key = pathname.slice(base.length + 1);
    if (req.method === 'GET') return download(res, key);
    api.state.stored.set(key, body);
    return sendJson(res, 200, { status: 'present', created: true });
  }

  async function handle(req, res) {
    const { pathname } = new URL(req.url, api.origin);
    const body = await bodyOf(req);
    const request = `${req.method} ${pathname.replace(base, '')}`;
    api.state.requests.push(request);
    if (pathname.endsWith('/sites.status')) return sendJson(res, 200, { result: { data: { live: api.state.live } } });
    const planned = api.state.intercept(request, body);
    if (planned === 'destroy') return req.socket.destroy();
    if (planned) return sendJson(res, planned.status, planned.body);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return sendJson(res, 401, refusal('TOKEN_INVALID', 'The sign-in token is not valid.'));
    }
    return answerFiles(req, res, pathname, body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => sendJson(res, 500, refusal('FAKE_FAILED', String(error))));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  api.origin = `http://127.0.0.1:${server.address().port}`;
  api.close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  return api;
}

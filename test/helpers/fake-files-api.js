// A fake server for the `foliwake asset` commands: the files API of one site (batch, whole-file PUT, upload sessions in
// parts that are resumed, download), and `sites.status` of core, which a refusal asks. Parts are taken in order and by
// their SHA-256 only, and a file by its own, as the engine does. Every request is recorded. `api.state.catalog` is its
// media catalog (fake-catalog.js); null plays a server without one. The uploads for the catalog have the same routes
// below `media/files`, with sessions of their own: they take every format by its rule, and `fwdl` with any bytes.
import { createHash } from 'node:crypto';
import http from 'node:http';

import { fakeCatalog } from './fake-catalog.js';

export const SITE = 'docs';
export const TOKEN = 'fwk_fake-files-token-0123456789';
export const PART_BYTES = 64 * 1024;

/** A refusal that repeats the key, its first letter written as a JSON escape: the same key once it is parsed. */
export function escapedKeyRefusal() {
  const code = TOKEN.charCodeAt(0).toString(16).padStart(4, '0');
  const body = JSON.stringify({ error: { code: 'ROLE_FORBIDS', message: `The key ${TOKEN} may not.` } });
  return body.replace(TOKEN, `\\u${code}${TOKEN.slice(1)}`);
}

export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** What the catalog refuses of the bytes of a file, as far as this server looks: a file that begins so is broken. */
export const BROKEN = Buffer.from('broken:');

const PICTURES = new Set(['jpg', 'png', 'webp', 'gif', 'avif', 'svg']);
const FORMATS = new Set([...PICTURES, 'mp3', 'csv', 'json', 'txt', 'geojson', 'fwix', 'mp4', 'fwdl']);

const refusal = (code, message, more = {}) => ({ error: { code, message, ...more } });

async function bodyOf(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** The advice with which the engine ends each refusal of a file as one of its format. */
const withWayOut = (message, ext) =>
  `${message} To keep the file as it is, only to be downloaded, upload it with the extension "fwdl" and name it with ` +
  `ext "fwdl" and original "${ext}".`;

/** Why the uploads for the catalog do not take a file of this format and size; null: they do. */
function declarationProblem({ ext, bytes }, maxBytes) {
  if (!FORMATS.has(ext)) {
    return { code: 'FILE_FORMAT_UNKNOWN', message: withWayOut(`.${ext} is no format the media catalog knows.`, ext) };
  }
  if (ext === 'fwdl' || bytes <= maxBytes) return null;
  return { code: 'CONTENT_DATA_TOO_LARGE', message: withWayOut('The file is too large.', ext) };
}

function contentProblem(ext, bytes) {
  const isBroken = ext !== 'fwdl' && bytes.subarray(0, BROKEN.length).equals(BROKEN);
  return isBroken ? { code: 'CONTENT_DATA_INVALID', message: withWayOut('It is not what its name says.', ext) } : null;
}

function sendText(res, status, text) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(text);
}

const sendJson = (res, status, body) => sendText(res, status, JSON.stringify(body));

/** A fresh state; a test changes it to play a server that refuses, checks for long or breaks off. */
const freshState = () => ({
  requests: [],
  /** `<sha256>.<ext>` → bytes. */
  stored: new Map(),
  /** `<sha256>.<ext>` → other bytes sent as the original of a picture. */
  originals: new Map(),
  /** session id → { key, bytes, parts } */
  sessions: new Map(),
  sessionsBegun: 0,
  /**
   * (request, body) → { status, body } (or `text`, sent as it is) answered instead, `destroy` to cut the connection,
   * `hold` to never answer, or undefined; may be a promise.
   */
  intercept: () => undefined,
  /** sha256 → answers of the batch (without sha256) given first, in order. */
  batchAnswers: new Map(),
  /** The answer of a completion when the file is not accepted at once. */
  completion: null,
  live: { site_release: 'sr_1' },
  /** The settings of the site, for `sites.get`; null: the server does not say. */
  entry: null,
  revision: 7,
  /** Extension → the code with which the uploads for sources refuse its files. */
  notTaken: new Map(),
  /** The largest file of a known format that the catalog takes. */
  maxBytes: 20 * 1024 * 1024,
  catalog: null,
});

function stateWithCatalog() {
  const state = freshState();
  state.catalog = fakeCatalog(() => state.stored);
  return state;
}

export async function startFilesApi() {
  const api = { state: stateWithCatalog(), origin: '', reset: () => (api.state = stateWithCatalog()) };
  const base = `/api/sites/${SITE}/files`;
  const catalogBase = `/api/sites/${SITE}/media/files`;

  function sessionOf(object, key, area) {
    const open = [...api.state.sessions].find(([, session]) => session.key === key && session.area === area);
    if (open) return open;
    const id = `up_${(api.state.sessionsBegun += 1)}`;
    const session = { key, area, bytes: object.bytes, parts: [] };
    api.state.sessions.set(id, session);
    return [id, session];
  }

  function uploadAction(object, key, area) {
    if (object.bytes <= PART_BYTES) return { href: `${api.origin}${area}/${key}`, method: 'PUT' };
    const [id, session] = sessionOf(object, key, area);
    const parts = Math.ceil(object.bytes / PART_BYTES);
    const nextPart = session.parts.length + 1;
    return { href: `${api.origin}${area}/uploads/${id}`, partBytes: PART_BYTES, nextPart, parts };
  }

  function answerFor(object, operation, area) {
    const { sha256, ext } = object;
    const problem = area === catalogBase ? declarationProblem(object, api.state.maxBytes) : null;
    if (problem) return { sha256, status: 'refused', ...problem };
    const code = area === base ? api.state.notTaken.get(ext) : undefined;
    if (code !== undefined) return { sha256, status: 'refused', code, message: `Said ${code}.` };
    const planned = api.state.batchAnswers.get(sha256)?.shift();
    if (planned) {
      if (planned.status === 'present') api.state.catalog?.unverified.delete(sha256);
      return { sha256, ...planned };
    }
    const key = `${sha256}.${ext}`;
    if (api.state.stored.has(key)) return { sha256, status: 'present' };
    if (operation === 'check') return { sha256, status: 'missing' };
    return { sha256, status: 'missing', upload: uploadAction(object, key, area) };
  }

  function complete(res, session) {
    const bytes = Buffer.concat(session.parts);
    if (bytes.length < session.bytes) {
      const nextPart = session.parts.length + 1;
      return sendJson(res, 409, refusal('UPLOAD_INCOMPLETE', 'Parts are missing.', { nextPart }));
    }
    if (sha256Of(bytes) !== session.key.split('.')[0]) {
      return sendJson(res, 422, refusal('UPLOAD_HASH_MISMATCH', 'The file has another SHA-256.'));
    }
    const problem = session.area === catalogBase ? contentProblem(session.key.split('.')[1], bytes) : null;
    if (problem) return sendJson(res, 422, { error: problem });
    api.state.stored.set(session.key, bytes);
    return sendJson(res, 200, api.state.completion ?? { status: 'present', created: true });
  }

  function takePart(req, res, session, n, body) {
    const nextPart = session.parts.length + 1;
    if (n !== nextPart) return sendJson(res, 409, refusal('PART_OUT_OF_ORDER', 'Another part is next.', { nextPart }));
    if (sha256Of(body) !== req.headers['x-part-sha256']) {
      return sendJson(res, 422, refusal('PART_REJECTED', 'The part has another SHA-256.'));
    }
    session.parts.push(body);
    return sendJson(res, 200, { nextPart: nextPart + 1 });
  }

  function answerSession(req, res, [id, part, isCompletion], body, area) {
    const session = api.state.sessions.get(id);
    if (session?.area !== area) return sendJson(res, 410, refusal('UPLOAD_EXPIRED', 'This upload is over.'));
    if (part) return takePart(req, res, session, Number(part), body);
    if (isCompletion) return complete(res, session);
    return sendJson(res, 200, { nextPart: session.parts.length + 1 });
  }

  function download(res, key) {
    const bytes = api.state.stored.get(key);
    if (!bytes) return sendJson(res, 404, refusal('FILE_NOT_STORED', 'The store does not hold this file.'));
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
    return res.end(bytes);
  }

  function answerFiles(req, res, pathname, body) {
    const area = pathname.startsWith(`${catalogBase}/`) ? catalogBase : base;
    if (area === catalogBase && !api.state.catalog?.takesFiles) {
      return sendJson(res, 404, refusal('NOT_FOUND', 'No such address.'));
    }
    if (pathname === `${area}/batch`) {
      const { operation, objects } = JSON.parse(body.toString('utf8'));
      return sendJson(res, 200, { objects: objects.map((object) => answerFor(object, operation, area)) });
    }
    const session = /\/uploads\/(up_\d+)(?:\/parts\/(\d+)|\/(complete))?$/.exec(pathname);
    if (session) return answerSession(req, res, session.slice(1), body, area);
    const key = pathname.slice(area.length + 1);
    if (req.method === 'GET') return download(res, key);
    const problem = area === catalogBase ? contentProblem(key.split('.')[1], body) : null;
    if (problem) return sendJson(res, 422, { error: problem });
    api.state.stored.set(key, body);
    return sendJson(res, 200, { status: 'present', created: true });
  }

  /** The original of a version of an item; `state.originals` plays what the storage has instead. */
  function original(res, id, n) {
    const version = api.state.catalog?.find(`~${id}`)?.versions.find((each) => each.n === Number(n));
    if (!version) return sendJson(res, 404, refusal('MEDIA_VERSION_UNKNOWN', 'No such version.'));
    const key = `${version.sha256}.${version.ext}`;
    const bytes = api.state.originals.get(key) ?? api.state.stored.get(key);
    if (!bytes) return sendJson(res, 404, refusal('MEDIA_ORIGINAL_MISSING', 'The picture cannot be read: it is gone.'));
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length });
    return res.end(bytes);
  }

  /** One call of core's `media.*`. */
  function answerCatalog(req, res, { pathname, searchParams }, body) {
    const name = pathname.split('/').at(-1);
    const input = JSON.parse(req.method === 'GET' ? searchParams.get('input') : body.toString('utf8'));
    const coreError = { code: 'PROCEDURE_UNKNOWN', category: 'not_found', retryable: false, message: `No ${name}.` };
    const missing = { error: { message: coreError.message, code: -32004, data: { path: name, coreError } } };
    const { status, body: answer } = api.state.catalog?.call(name, input) ?? { status: 404, body: missing };
    return answer === undefined ? req.socket.destroy() : sendJson(res, status, answer);
  }

  async function handle(req, res) {
    const url = new URL(req.url, api.origin);
    const { pathname } = url;
    const body = await bodyOf(req);
    // Both sections of the uploads are recorded alike, that of the catalog with its name before.
    const request = `${req.method} ${pathname.replace(catalogBase, '/catalog').replace(base, '')}`;
    api.state.requests.push(request);
    if (pathname.endsWith('/sites.status')) return sendJson(res, 200, { result: { data: { live: api.state.live } } });
    if (pathname.endsWith('/sites.get') && api.state.entry !== null) {
      return sendJson(res, 200, {
        result: { data: { site: SITE, revision: api.state.revision, entry: api.state.entry } },
      });
    }
    const planned = await api.state.intercept(request, body);
    if (planned === 'destroy') return req.socket.destroy();
    if (planned === 'hold') return;
    if (planned?.text) return sendText(res, planned.status, planned.text);
    if (planned) return sendJson(res, planned.status, planned.body);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return sendJson(res, 401, refusal('TOKEN_INVALID', 'The sign-in token is not valid.'));
    }
    if (pathname.startsWith('/api/rpc/media.')) return answerCatalog(req, res, url, body);
    const asked = /\/media\/items\/(\w+)\/versions\/(\d+)$/.exec(pathname);
    if (asked) return original(res, asked[1], asked[2]);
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

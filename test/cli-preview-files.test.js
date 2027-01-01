// `foliwake preview` sends data files and pointers (file layer slice 4d, foliwake/foliwake#119): the path rules
// ported from the engine (reserved data paths, what a push takes), the pointer format (canonical bytes only, the
// engine's codes), the folder plan (a real file beside its pointer is never sent; large data files go by upload),
// and a preview against a fake core and a fake files API (check batch, whole-file PUT, an upload session in parts),
// with the refusals: a missing blob, a local file that is not its pointer's, no files.write grant, an older engine.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, test } from 'node:test';

import { isPushedFile, isReservedDataPath, pointedFormatOf } from '../packages/cli/dist/files/data-paths.js';
import { parsePointer, pointerBytes } from '../packages/cli/dist/files/pointer.js';
import { planFolder } from '../packages/cli/dist/files/folder-plan.js';
import { FolderPushError, fitInline, pushFolder } from '../packages/cli/dist/files/folder-push.js';
import { scanFolder } from '../packages/cli/dist/files/folder-scan.js';
import { NEEDED_ENGINE } from '../packages/cli/dist/project-files.js';
import { previewProject } from '../packages/cli/dist/project-preview.js';
import { operation } from './fixtures/cli-answers.js';
import { timetableFile } from './helpers/indexed-file-fixtures.js';
import { cutVideo, goodVideo } from './helpers/video.js';

const run = promisify(execFile);
const KB = 1024;
const SITE = 'my-site';
const TOKEN = 'fwk_test-token-0123456789';
const PART_BYTES = 128 * KB;

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pointerOf = (bytes, type) => pointerBytes({ sha256: sha256Of(bytes), bytes: bytes.length, type });
/** Bytes that differ per seed, so two files never share a SHA-256. */
const bytesOf = (size, seed) => Buffer.alloc(size, seed);

describe('path rules mirrored from the engine', () => {
  test('reserved data paths never stand behind a pointer', () => {
    for (const file of ['x.geojson.companions.json', 'a/t.mp3.source.json', 'a/T.MP3.source.json', 'x.shp.zip']) {
      assert.equal(isReservedDataPath(file), true, file);
      assert.equal(pointedFormatOf(file), null, file);
    }
    assert.equal(isReservedDataPath('a.mp3.ptr'), true);
    assert.equal(isReservedDataPath('notes.source.json'), false);
  });

  test('data kinds and their media types', () => {
    assert.equal(pointedFormatOf('a/t.mp3').contentType, 'audio/mpeg');
    assert.equal(pointedFormatOf('x.GeoJSON').ext, '.geojson');
    assert.equal(pointedFormatOf('d.csv').contentType, 'text/csv; charset=utf-8');
    assert.equal(pointedFormatOf('d.json').contentType, 'application/json');
    assert.equal(pointedFormatOf('turn.MP4').contentType, 'video/mp4');
    assert.equal(pointedFormatOf('img.png'), null);
    assert.equal(pointedFormatOf('x.zip'), null);
  });

  test('what a push takes: the engine push schema rule', () => {
    const tables = ['x.csv', 'r.json', 'rows.jsonl', 'ROWS.JSONL'];
    for (const file of ['a.md', 'img/a.png', 'x.geojson', 't.mp3', 't.mp3.ptr', 'x.shp.zip', ...tables]) {
      assert.equal(isPushedFile(file), true, file);
    }
    for (const file of ['a.html', 'a.js', 'a.svg', 'a.exe']) assert.equal(isPushedFile(file), false, file);
  });
});

describe('the pointer format', () => {
  const sha256 = 'a'.repeat(64);

  test('canonical bytes: sorted keys, no spaces, one newline', () => {
    const bytes = pointerBytes({ sha256, bytes: 12, type: 'audio/mpeg' });
    const sorted = { bytes: 12, schema: 'foliwake-pointer/1', sha256, type: 'audio/mpeg' };
    assert.equal(bytes.toString('utf8'), `${JSON.stringify(sorted)}\n`);
    assert.deepEqual(parsePointer(bytes, 'p').pointer, { sha256, bytes: 12, type: 'audio/mpeg' });
  });

  test('any other spelling is refused with the engine code', () => {
    const record = { schema: 'foliwake-pointer/1', sha256, bytes: 12, type: 'audio/mpeg' };
    for (const text of [JSON.stringify(record), `${JSON.stringify(record, null, 1)}\n`, '{}\n', 'x']) {
      const parsed = parsePointer(Buffer.from(text), 'p');
      assert.equal(parsed.ok, false, text);
      assert.equal(parsed.code, 'CONTENT_POINTER_INVALID');
    }
    assert.match(parsePointer(Buffer.alloc(1025, 32), 'p').message, /larger than 1024 bytes/);
  });
});

async function writeFiles(root, files) {
  for (const [file, bytes] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), bytes);
  }
}

describe('the folder plan', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-plan-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('pointers and large data files are blobs; the real file beside its pointer is never inline', async () => {
    const dir = await mkdtemp(path.join(root, 'a-'));
    const narration = bytesOf(300 * KB, 1);
    await writeFiles(dir, {
      'index.md': '# Hi\n',
      'a/t.mp3': narration,
      'a/t.mp3.ptr': pointerOf(narration, 'audio/mpeg'),
      'a/big.geojson': bytesOf(300 * KB, 2),
      'a/small.geojson': '{}',
      'a/big.geojson.companions.json': bytesOf(300 * KB, 3),
      'page.html': '<p>',
    });
    const plan = await planFolder((await scanFolder(dir, 'content/')).files, 256 * KB);
    assert.deepEqual(plan.problems, []);
    const inline = plan.inline.map((file) => file.path);
    assert.deepEqual(inline, ['a/big.geojson.companions.json', 'a/small.geojson', 'index.md']);
    const blobs = plan.blobs.map((blob) => [blob.path, blob.pointed, blob.local !== null, blob.ext]);
    assert.deepEqual(blobs, [
      ['a/big.geojson', false, true, 'geojson'],
      ['a/t.mp3', true, true, 'mp3'],
    ]);
  });

  test('a pointer whose local file differs, of no data kind, or of the wrong type is a problem', async () => {
    const dir = await mkdtemp(path.join(root, 'b-'));
    await writeFiles(dir, {
      'index.md': '# Hi\n',
      'a.mp3': 'other bytes',
      'a.mp3.ptr': pointerOf(Buffer.from('the bytes'), 'audio/mpeg'),
      'b.png.ptr': pointerOf(Buffer.from('x'), 'image/png'),
      'c.csv.ptr': pointerOf(Buffer.from('x'), 'text/csv'),
    });
    const { problems } = await planFolder((await scanFolder(dir, 'content/')).files, 256 * KB);
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^CONTENT_POINTER_MISMATCH: a\.mp3 is not the file its pointer names/);
    assert.match(problems[1], /b\.png\.ptr: CONTENT_POINTER_INVALID: b\.png\.ptr stands for no data file kind/);
    assert.match(problems[2], /c\.csv\.ptr: CONTENT_POINTER_INVALID: .*names type "text\/csv"/);
  });

  const noClient = () => {
    throw new Error('the files API was asked');
  };

  test('paths that differ in case only are refused before any upload', async () => {
    const dir = await mkdtemp(path.join(root, 'c-'));
    await writeFiles(dir, {
      'index.md': '# Hi\n',
      'one.csv': bytesOf(300 * KB, 101),
      'two.csv': bytesOf(300 * KB, 102),
    });
    const scanned = (await scanFolder(dir, 'content/')).files;
    const renamed = { 'one.csv': 'Map.csv', 'two.csv': 'map.csv' }; // two names one case-sensitive disk can hold
    const files = scanned.map((file) => ({ ...file, path: renamed[file.path] ?? file.path }));
    const error = await pushFolder({ files, problems: [] }, noClient).catch((thrown) => thrown);
    assert.ok(error instanceof FolderPushError, String(error));
    assert.match(error.message, /Map\.csv\.ptr and map\.csv\.ptr: the push takes no two paths that differ in case/);
  });

  test('inline files retain about the bytes they carry', async () => {
    const dir = await mkdtemp(path.join(root, 'd-'));
    const files = { 'index.md': '# Hi\n' };
    for (let index = 0; index < 300; index++) files[`r/${index}.json`] = bytesOf(100, index % 250);
    await writeFiles(dir, files);
    const pushed = await pushFolder(await scanFolder(dir, 'content/'), noClient);
    const carried = pushed.files.reduce((sum, file) => sum + file.bytes.length, 0);
    const retained = pushed.files.reduce((sum, file) => sum + file.bytes.buffer.byteLength, 0);
    assert.equal(pushed.files.length, 301);
    assert.ok(retained <= carried + pushed.files.length, `${retained} bytes retained for ${carried}`);
  });

  /** `count` files of `size` bytes, 15 folders deep: each path is about 390 characters. */
  async function deepFolder(name, extension, count, size) {
    const dir = await mkdtemp(path.join(root, `${name}-`));
    const deep = Array.from({ length: 15 }, (_, index) => `${String(index).padStart(2, '0')}_${'x'.repeat(21)}`);
    const files = { 'index.md': '# Hi\n' };
    for (let index = 0; index < count; index++) {
      const bytes = Buffer.from(`${index}`.padEnd(size, '.'));
      files[`${deep.join('/')}/f${String(index).padStart(4, '0')}.${extension}`] = bytes;
    }
    await writeFiles(dir, files);
    return (await scanFolder(dir, 'content/')).files;
  }

  test('many small pages with long paths: refused for the 1 MB request before any upload', async () => {
    const files = await deepFolder('e', 'md', 1500, 300);
    assert.ok(files.reduce((sum, file) => sum + file.size, 0) < 500_000);
    const plan = await planFolder(files, 256 * KB);
    await fitInline(plan);
    assert.equal(plan.blobs.length, 0);
    assert.equal(plan.problems.length, 1);
    assert.match(plan.problems[0], /bytes as a request; one push takes 500 KB of files and 1 MB of request/);
  });

  test('many small data files with long paths: enough go by pointer that the request fits', async () => {
    const files = await deepFolder('f', 'csv', 1500, 300);
    const plan = await planFolder(files, 256 * KB);
    await fitInline(plan);
    assert.deepEqual(plan.problems, []);
    assert.ok(plan.blobs.length > 0 && plan.blobs.length < 1500, `${plan.blobs.length} by pointer`);
    const body = JSON.stringify(
      [...plan.inline.map((file) => ({ path: file.path, data: Buffer.alloc(file.size).toString('base64') }))].concat(
        plan.blobs.map((blob) => ({ path: `${blob.path}.ptr`, data: pointerBytes(blob).toString('base64') })),
      ),
    );
    assert.ok(body.length < 1_000_000, `${body.length} bytes`);
  });
});

/**
 * A fake of the engine's files API (docs/contracts/files-api.md): a check and an upload batch, a whole-file PUT up to
 * PART_BYTES and a session in parts above it. `mode`: 'ok', 'old' (no files API: 404), 'forbidden' (403).
 */
async function startFilesApi() {
  const state = {
    mode: 'ok',
    stored: new Map(),
    sessions: new Map(),
    requests: [],
    refuse: new Set(),
    refusal: 'FILE_KIND_NOT_ALLOWED',
    downAs: 'STORE_DOWN',
    onRequest: () => undefined,
    elsewhere: '',
    limited: 0,
  };
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const bodyOf = async (req) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const base = `/api/sites/${SITE}/files`;
  let origin = '';
  function answerFor(object, operation) {
    const key = `${object.sha256}.${object.ext}`;
    if (state.refuse.has(object.ext)) {
      return { sha256: object.sha256, status: 'refused', code: state.refusal, message: 'not allowed' };
    }
    if (state.stored.has(key)) return { sha256: object.sha256, status: 'present' };
    if (operation === 'check') return { sha256: object.sha256, status: 'missing' };
    if (object.bytes <= PART_BYTES) {
      return { sha256: object.sha256, status: 'missing', upload: { href: `${origin}${base}/${key}`, method: 'PUT' } };
    }
    const id = `up_${state.sessions.size + 1}`;
    const parts = Math.ceil(object.bytes / PART_BYTES);
    state.sessions.set(id, { key, sha256: object.sha256, chunks: [] });
    const href = `${origin}${base}/uploads/${id}`;
    const upload = { href, partBytes: PART_BYTES, nextPart: 1, parts, expiresAt: 'x' };
    return { sha256: object.sha256, status: 'missing', upload };
  }
  async function handle(req, res) {
    const url = new URL(req.url, origin);
    const body = await bodyOf(req);
    state.requests.push(`${req.method} ${url.pathname}`);
    await state.onRequest(url.pathname, body);
    if (state.mode === 'old') return send(res, 404, { error: { code: 'NOT_FOUND', message: 'no route' } });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 401, { error: { code: 'TOKEN_INVALID' } });
    if (state.mode === 'forbidden') return send(res, 403, { error: { code: 'ROLE_FORBIDS', message: 'no' } });
    if (state.limited > 0 && req.method === 'PUT') {
      state.limited -= 1;
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
      return res.end(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Too many file requests.' } }));
    }
    if (state.mode === 'down') return send(res, 503, { error: { code: state.downAs, message: 'no store' } });
    if (state.mode === 'malformed') return send(res, 200, { objects: 'not a list' });
    if (state.mode === 'redirect' && req.method === 'PUT') {
      res.writeHead(307, { location: `${state.elsewhere}${url.pathname}` });
      return res.end();
    }
    if (req.method === 'POST' && url.pathname === `${base}/batch`) {
      const { operation, objects } = JSON.parse(body.toString('utf8'));
      return send(res, 200, { objects: objects.map((object) => answerFor(object, operation)) });
    }
    const session = /\/uploads\/(up_\d+)(?:\/parts\/(\d+)|\/(complete))?$/.exec(url.pathname);
    if (session && state.mode === 'session-gone') {
      return send(res, 404, { error: { code: 'UPLOAD_UNKNOWN', message: 'There is no such upload.' } });
    }
    if (session) {
      const record = state.sessions.get(session[1]);
      if (session[2]) record.chunks.push(body);
      if (session[3]) {
        const whole = Buffer.concat(record.chunks);
        if (sha256Of(whole) !== record.sha256) return send(res, 422, { error: { code: 'UPLOAD_HASH_MISMATCH' } });
        state.stored.set(record.key, whole);
        return send(res, 200, { status: 'present', created: true });
      }
      return send(res, 200, { nextPart: record.chunks.length + 1 });
    }
    if (req.method === 'PUT' && url.pathname.startsWith(`${base}/`)) {
      const key = url.pathname.slice(base.length + 1);
      if (sha256Of(body) !== key.split('.')[0]) return send(res, 422, { error: { code: 'UPLOAD_HASH_MISMATCH' } });
      state.stored.set(key, body);
      return send(res, 200, { status: 'present', created: true });
    }
    return send(res, 404, { error: { code: 'NOT_FOUND' } });
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => send(res, 500, { error: { message: String(error) } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return { state, origin, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** The release 1 of a site that was created with its code. */
const FIRST_RELEASE = { site_release: `sr_${'0'.repeat(32)}`, code_release: `cd_${'0'.repeat(64)}`, generation: 1 };

/**
 * A fake core: one cli-push source, the push recorded (or refused with `pushError`), every operation succeeded.
 * `live`: the live release, null for a site that was created without code.
 */
function fakeCore({ pushError = null, live = FIRST_RELEASE } = {}) {
  const pushes = [];
  const siteRelease = `sr_${'1'.repeat(32)}`;
  const snapshot = 'ss_1';
  const results = [{ source: 'content', accepted: true, snapshot, selected: { snapshot } }];
  let preview = null;
  const core = {
    sources: {
      list: async () => ({ sources: [{ id: 'content', plugin: 'cli-push', selected: { snapshot: 'ss_1' } }] }),
      push: async (input) => {
        if (pushError) throw { coreError: pushError };
        pushes.push(input);
        return { ...operation('sync', { results }), id: 'push' };
      },
    },
    operations: {
      wait: async ({ id }) => {
        if (id === 'push') return operation('sync', { results });
        preview = { site_release: siteRelease, inputs: { content: { snapshot } } };
        return operation('preview', { siteRelease, diagnostics: [] });
      },
    },
    sites: {
      status: async () => ({ live, preview, previewVersion: preview }),
      list: async () => ({ sites: [{ id: SITE, previewUrl: '-' }] }),
    },
    channels: { preview: async () => operation('preview', { siteRelease: `sr_${'1'.repeat(32)}` }) },
  };
  return { core, pushes };
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

/** A project with its code committed (`code`: more code files, such as collections/) and content/ beside it. */
async function project(root, origin, content, code = {}) {
  const cwd = await mkdtemp(path.join(root, 'site-'));
  await writeFiles(cwd, { 'styles.css': 'body{}\n', ...code });
  await run('git', ['init', '--quiet'], { cwd, env: GIT_ENV });
  await run('git', ['add', '-A'], { cwd, env: GIT_ENV });
  await run('git', ['commit', '--quiet', '-m', 'code'], { cwd, env: GIT_ENV });
  await writeFiles(path.join(cwd, 'content'), content);
  await mkdir(path.join(cwd, '.foliwake'));
  const connection = { server: origin, site: SITE, org: 'acme-org' };
  await writeFile(path.join(cwd, '.foliwake', 'connection.json'), JSON.stringify(connection));
  return cwd;
}

describe('preview of a folder with data files and pointers', () => {
  let root;
  let api;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-preview-files-'));
    api = await startFilesApi();
  });
  after(async () => {
    try {
      await api.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  async function preview(content, fake = fakeCore(), mode = 'ok', code = {}, onMade = () => undefined) {
    api.state.mode = mode;
    const cwd = await project(root, api.origin, content, code);
    onMade(cwd);
    const out = [];
    const err = [];
    const io = { out: (text = '') => out.push(text), err: (text = '') => err.push(text), callerFor: () => fake.core };
    const env = { ...GIT_ENV, FOLIWAKE_SERVER: api.origin, FOLIWAKE_TOKEN: TOKEN, FOLIWAKE_CONFIG_DIR: root };
    const outcome = await previewProject({ cwd, env }, io);
    return { outcome, out: out.join('\n'), err: err.join('\n'), pushes: fake.pushes };
  }

  const pushedPaths = (push) => push.files.map((file) => file.path);
  const pushedText = (push, file) =>
    Buffer.from(push.files.find((each) => each.path === file).data, 'base64').toString('utf8');

  test('large files are uploaded (one PUT, a session in parts), pointers pushed in their place', async () => {
    const whole = bytesOf(100 * KB, 11);
    const inParts = bytesOf(300 * KB, 12);
    const stored = bytesOf(50 * KB, 13);
    api.state.stored.set(`${sha256Of(stored)}.mp3`, stored);
    const run = await preview({
      'index.md': '# Hi\n',
      'img/a.png': 'png',
      'data/places.geojson': '{"type":"FeatureCollection","features":[]}',
      'data/big.geojson': inParts,
      'audio/stored.mp3.ptr': pointerOf(stored, 'audio/mpeg'),
      'audio/local.mp3': whole,
      'audio/local.mp3.ptr': pointerOf(whole, 'audio/mpeg'),
      'audio/local.mp3.source.json': '{"sha256":"x"}',
    });
    assert.equal(run.outcome.exit, 0, run.err);
    const [push] = run.pushes;
    assert.deepEqual(pushedPaths(push), [
      'audio/local.mp3.ptr',
      'audio/local.mp3.source.json',
      'audio/stored.mp3.ptr',
      'data/big.geojson.ptr',
      'data/places.geojson',
      'img/a.png',
      'index.md',
    ]);
    assert.equal(pushedText(push, 'data/big.geojson.ptr'), pointerOf(inParts, 'application/geo+json').toString());
    assert.equal(api.state.stored.get(`${sha256Of(whole)}.mp3`).length, whole.length);
    assert.equal(api.state.stored.get(`${sha256Of(inParts)}.geojson`).length, inParts.length);
    assert.match(run.out, /Files sent by pointer: 3 \(1 already stored, 2 uploaded, 409600 bytes sent\)/);
    const checks = api.state.requests.filter((request) => request.endsWith('/batch'));
    assert.ok(checks.length >= 1);
  });

  test('a real indexed file above 256 KiB is uploaded; the push has its pointer and none of its bytes', async () => {
    const bytes = timetableFile();
    assert.ok(bytes.length > 256 * KB, `${bytes.length} bytes`);
    const run = await preview({ 'index.md': '[Times](./data/times.fwix)\n', 'data/times.fwix': bytes });
    assert.equal(run.outcome.exit, 0, run.err);
    const [push] = run.pushes;
    assert.deepEqual(pushedPaths(push).sort(), ['data/times.fwix.ptr', 'index.md']);
    const pointer = pointerOf(bytes, 'application/vnd.foliwake.fwix').toString();
    assert.equal(pushedText(push, 'data/times.fwix.ptr'), pointer);
    assert.deepEqual(api.state.stored.get(`${sha256Of(bytes)}.fwix`), bytes);
    assert.deepEqual(run.outcome.notSent, []);
  });

  test('a pointer to a blob the store lacks, with no local copy, stops the preview before the push', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3.ptr': pointerOf(bytesOf(10, 21), 'audio/mpeg') });
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /a\.mp3: its pointer names a file the site's store does not hold/);
    assert.deepEqual(run.pushes, []);
  });

  test('a kind the site refuses is named with its code', async () => {
    api.state.refuse.add('csv');
    try {
      const run = await preview({ 'index.md': '# Hi\n', 'd.csv': bytesOf(300 * KB, 65) });
      assert.equal(run.outcome.exit, 1);
      assert.match(run.err, /d\.csv: refused \(FILE_KIND_NOT_ALLOWED\)/);
      assert.deepEqual(run.pushes, []);
    } finally {
      api.state.refuse.delete('csv');
    }
  });

  describe('videos', () => {
    const CLIP = goodVideo('a turn');
    const LARGE = goodVideo(bytesOf(300 * KB, 71));
    /** What a current server says of every site: a limit for each kind, whatever the site takes. */
    const LIMITS = { geojson: {}, audio: {}, text: {}, indexed: {}, video: {}, image: {} };
    const every = { 'clip.mp4': CLIP, 'cut.mp4': cutVideo(), 'large.mp4': LARGE, 'my clip.mp4': CLIP };
    const names = Object.keys(every);
    function currentCore(files) {
      const fake = fakeCore();
      const { status } = fake.core.sites;
      fake.core.sites.status = async () => ({ ...(await status()), files });
      return fake;
    }
    const puts = () => api.state.requests.filter((request) => request.startsWith('PUT')).length;
    async function withoutVideos(refusal, run) {
      Object.assign(api.state, { refusal });
      api.state.refuse.add('mp4');
      try {
        return await run();
      } finally {
        api.state.refuse.delete('mp4');
        api.state.refusal = 'FILE_KIND_NOT_ALLOWED';
      }
    }

    const SITES = [
      ['a current engine, `files: {}`', { limits: LIMITS }, 'FILE_KIND_NOT_ALLOWED'],
      ['a current engine, no `files`', null, 'FILES_NOT_ENABLED'],
      ['an older engine', { limits: { audio: {} } }, 'FILE_KIND_NOT_ALLOWED'],
    ];
    for (const [what, files, refusal] of SITES) {
      test(`${what}: left out with one line, small, large, broken and badly named`, async () => {
        const before = puts();
        const send = () => preview({ 'index.md': '# Hi\n', ...every }, currentCore(files));
        const run = await withoutVideos(refusal, send);
        assert.equal(run.outcome.exit, 0, run.err);
        assert.deepEqual(pushedPaths(run.pushes[0]), ['index.md']);
        assert.equal(run.err, `Left out of content/, since site ${SITE} does not take videos: ${names.join(', ')}`);
        assert.deepEqual(
          run.outcome.notSent,
          names.map((file) => ({ path: file, reason: 'type' })),
        );
        assert.equal(puts(), before);
      });
    }

    test('a site that takes them: a small one inline, a large one by pointer', async () => {
      const content = { 'index.md': '# Hi\n', 'clip.mp4': CLIP, 'large.mp4': LARGE };
      const run = await preview(content, currentCore({ limits: LIMITS }));
      assert.equal(run.outcome.exit, 0, run.err);
      assert.deepEqual(pushedPaths(run.pushes[0]), ['clip.mp4', 'index.md', 'large.mp4.ptr']);
      assert.equal(run.pushes[0].files[0].data, CLIP.toString('base64'));
      assert.equal(run.err, '');
      assert.deepEqual(run.outcome.notSent, []);
    });

    test('a site that takes them: a broken one stops the preview before anything is sent', async () => {
      const before = puts();
      const broken = { 'cut.mp4': cutVideo(), 'large.mp4': LARGE.subarray(0, -1) };
      for (const [file, bytes] of Object.entries(broken)) {
        const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': bytesOf(300 * KB, 72), [file]: bytes });
        assert.equal(run.outcome.exit, 1);
        assert.match(run.err, new RegExp(`${file}: CONTENT_DATA_INVALID: The file is cut off`));
        assert.deepEqual([run.pushes, puts()], [[], before]);
      }
      const named = await preview({ 'index.md': '# Hi\n', 'my clip.mp4': CLIP });
      assert.match(named.err, /my clip\.mp4: the push cannot carry this path/);
    });

    test('a sign-in that may not ask, and an engine without the question: left out, and said why', async () => {
      for (const [mode, code] of Object.entries({ forbidden: 'ROLE_FORBIDS', old: 'NOT_FOUND' })) {
        const run = await preview({ 'index.md': '# Hi\n', 'clip.mp4': CLIP }, fakeCore(), mode);
        assert.equal(run.outcome.exit, 0, run.err);
        assert.match(run.err, new RegExp(`did not say whether site ${SITE} takes videos \\(${code}\\): clip\\.mp4$`));
      }
    });

    for (const code of ['STORE_DOWN', 'FILE_CHECK_TIMEOUT', 'FILE_CHECK_FAILED']) {
      test(`a server that cannot answer now (${code}) is taken for neither yes nor no`, async () => {
        api.state.downAs = code;
        const run = await preview({ 'index.md': '# Hi\n', 'clip.mp4': CLIP }, fakeCore(), 'down');
        assert.equal(run.outcome.exit, 1);
        assert.match(run.err, new RegExp(code));
        assert.deepEqual(run.pushes, []);
      });
    }

    test('the bytes that were checked are sent, whatever becomes of the file meanwhile', async () => {
      const large = bytesOf(300 * KB, 73);
      let cwd;
      api.state.onRequest = async (request, body) => {
        if (request.endsWith('/batch') && body.includes(sha256Of(large))) {
          await writeFile(path.join(cwd, 'content/clip.mp4'), CLIP.subarray(0, -1));
        }
      };
      try {
        const content = { 'index.md': '# Hi\n', 'clip.mp4': CLIP, 'a.mp3': large };
        const run = await preview(content, fakeCore(), 'ok', {}, (made) => (cwd = made));
        assert.equal(run.outcome.exit, 0, run.err);
        const sent = run.pushes[0].files.find((file) => file.path === 'clip.mp4');
        assert.equal(sent.data, CLIP.toString('base64'));
        assert.equal((await readFile(path.join(cwd, 'content/clip.mp4'))).length, CLIP.length - 1);
      } finally {
        api.state.onRequest = () => undefined;
      }
    });

    test('a folder without videos asks nothing', async () => {
      const before = api.state.requests.length;
      assert.equal((await preview({ 'index.md': '# Hi\n' })).outcome.exit, 0);
      assert.equal(api.state.requests.length, before);
    });
  });

  test('an invalid pointer is refused locally with the engine code', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3.ptr': '{"bytes": 1}\n' });
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /a\.mp3\.ptr: CONTENT_POINTER_INVALID: Pointer a\.mp3\.ptr must have exactly the fields/);
  });

  test('no files.write grant: the refusal says which sign-in may store files', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': bytesOf(300 * KB, 31) }, fakeCore(), 'forbidden');
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /The files API refused \(ROLE_FORBIDS\)/);
    assert.match(run.err, /admin, developer or author; not a CI key/);
  });

  test('an engine without a files API: the needed engine is named, nothing is pushed', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': bytesOf(300 * KB, 41) }, fakeCore(), 'old');
    assert.equal(run.outcome.exit, 1);
    assert.ok(run.err.includes(NEEDED_ENGINE), run.err);
    assert.deepEqual(run.pushes, []);
  });

  test('an engine whose push takes pages and images only: the refusal names the files and the engine', async () => {
    const pushError = {
      code: 'INVALID_INPUT',
      category: 'invalid',
      message: 'The input of this operation is not valid.',
      fields: [{ path: 'files.0.path', message: 'is not valid' }],
    };
    const run = await preview({ 'index.md': '# Hi\n', 'data.geojson': '{}' }, fakeCore({ pushError }));
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /cannot take data files or pointers from a project folder \(data\.geojson\)/);
    assert.ok(run.err.includes(NEEDED_ENGINE), run.err);
  });

  test('a site without release 1: the missing step is named and nothing is sent', async () => {
    const run = await preview({ 'index.md': '# Home\n' }, fakeCore({ live: null }));
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /has no release 1 yet: it was created without code/);
    assert.match(run.err, /foliwake code prepare/);
    assert.deepEqual(run.pushes, []);
  });

  test('pages and images only: no files API request at all', async () => {
    const before = api.state.requests.length;
    const run = await preview({ 'index.md': '# Hi\n', 'a.png': 'png' }, fakeCore(), 'old');
    assert.equal(run.outcome.exit, 0, run.err);
    assert.equal(api.state.requests.length, before);
    assert.deepEqual(pushedPaths(run.pushes[0]), ['a.png', 'index.md']);
  });
  test('a pointer name the push cannot carry stops the preview; its real file is never inline', async () => {
    const name = `${'n'.repeat(94)}.csv`;
    const before = api.state.requests.length;
    const run = await preview({ 'index.md': '# Hi\n', [name]: 'a,b\n', [`${name}.ptr`]: 'x' });
    assert.equal(run.outcome.exit, 1);
    assert.ok(run.err.includes(`${name}.ptr: the push cannot carry this path`), run.err);
    assert.deepEqual(run.pushes, []);
    assert.equal(api.state.requests.length, before);
  });

  test('a data file under a folder whose name the push refuses is reported, not left out', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'my data/places.geojson': '{}', 'my data/notes.html': '<p>' });
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /my data\/places\.geojson: the push cannot carry this path/);
    assert.doesNotMatch(run.err, /notes\.html: the push cannot/, 'of no pushed type: no problem to solve');
    assert.deepEqual(run.outcome.notSent, [{ path: 'my data/notes.html', reason: 'type' }]);
    assert.deepEqual(run.pushes, []);
  });

  test('more than 16 names or 400 characters is refused here, not taken for an older engine', async () => {
    const deep = `${Array.from({ length: 16 }, (_, index) => `d${index}`).join('/')}/x.csv`;
    const run = await preview({ 'index.md': '# Hi\n', [deep]: 'a\n' });
    assert.equal(run.outcome.exit, 1);
    assert.ok(run.err.includes(`${deep}: the push cannot carry this path`), run.err);
    assert.ok(!run.err.includes(NEEDED_ENGINE), run.err);
    assert.deepEqual(run.pushes, []);
  });

  test('a symbolic link as content/ is refused before it is walked', async () => {
    const elsewhere = await mkdtemp(path.join(root, 'other-'));
    await writeFiles(elsewhere, { 'index.md': '# Other\n', 'secret.csv': 'a\n' });
    const cwd = await project(root, api.origin, {});
    await rm(path.join(cwd, 'content'), { recursive: true, force: true });
    await symlink(elsewhere, path.join(cwd, 'content'));
    const fake = fakeCore();
    const err = [];
    const io = { out: () => {}, err: (text = '') => err.push(text), callerFor: () => fake.core };
    const env = { ...GIT_ENV, FOLIWAKE_SERVER: api.origin, FOLIWAKE_TOKEN: TOKEN, FOLIWAKE_CONFIG_DIR: root };
    const outcome = await previewProject({ cwd, env }, io);
    assert.equal(outcome.exit, 1);
    assert.match(err.join('\n'), /content\/ is a symbolic link/);
    assert.deepEqual(fake.pushes, []);
  });

  test('an upload session the server does not know (UPLOAD_UNKNOWN) is its error, not an older engine', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': bytesOf(300 * KB, 51) }, fakeCore(), 'session-gone');
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /^ *a\.mp3: not stored \(UPLOAD_UNKNOWN\): There is no such upload/m);
    assert.ok(!run.err.includes(NEEDED_ENGINE), run.err);
  });

  test('a malformed check answer is a protocol error, not an older engine', async () => {
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': bytesOf(300 * KB, 52) }, fakeCore(), 'malformed');
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /UPLOAD_UNEXPECTED_ANSWER/);
    assert.ok(!run.err.includes(NEEDED_ENGINE), run.err);
  });

  test('a push too large for its pages and images is refused before any upload or large read', async () => {
    const before = api.state.requests.length;
    const run = await preview({
      'index.md': '# Hi\n',
      'big.png': bytesOf(600 * KB, 61),
      'map.shp.zip': bytesOf(700 * KB, 62),
      'a.mp3': bytesOf(1024 * KB, 63),
    });
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /one push takes 500 KB of files/);
    assert.equal(api.state.requests.length, before);
    assert.deepEqual(run.pushes, []);
  });

  test('small data files go by pointer when the inline files would be too large', async () => {
    const files = { 'index.md': '# Hi\n' };
    for (const seed of [71, 72, 73]) files[`d${seed}.csv`] = bytesOf(200 * KB, seed);
    const run = await preview(files);
    assert.equal(run.outcome.exit, 0, run.err);
    const paths = pushedPaths(run.pushes[0]);
    // 3 × 200 KiB is over 500 KB; one goes by pointer, and the push fits.
    assert.equal(paths.filter((file) => file.endsWith('.csv.ptr')).length, 1);
    assert.equal(paths.filter((file) => file.endsWith('.csv')).length, 2);
    for (const file of paths.filter((each) => each.endsWith('.ptr'))) {
      const bytes = files[file.slice(0, -4)];
      assert.equal(api.state.stored.get(`${sha256Of(bytes)}.csv`).length, bytes.length);
    }
  });

  /** Collection files reading these paths of content/ (`source` the id, or none: the primary source). */
  const collectionsReading = (tables) =>
    Object.fromEntries(
      Object.entries(tables).map(([name, from]) => [
        `collections/${name}.json`,
        JSON.stringify({ schema: 'foliwake-collection/1', model: 'row', from }),
      ]),
    );

  test('tables of collections go inline at any size, .jsonl too; other data files by pointer', async () => {
    const files = {
      'index.md': '# Hi\n',
      'data/events.csv': bytesOf(300 * KB, 91),
      'data/terms.jsonl': bytesOf(100 * KB, 92),
      'data/other.csv': bytesOf(300 * KB, 93),
    };
    const code = collectionsReading({
      events: { path: 'data/events.csv' },
      terms: { source: 'content', path: 'data/terms.jsonl' },
      elsewhere: { source: 'drive', path: 'data/other.csv' },
    });
    const run = await preview(files, fakeCore(), 'ok', code);
    assert.equal(run.outcome.exit, 0, run.err);
    const [push] = run.pushes;
    assert.deepEqual(pushedPaths(push), ['data/events.csv', 'data/other.csv.ptr', 'data/terms.jsonl', 'index.md']);
    for (const table of ['data/events.csv', 'data/terms.jsonl']) {
      const sent = push.files.find((file) => file.path === table).data;
      assert.equal(sent, files[table].toString('base64'), table);
    }
    assert.ok(!api.state.stored.has(`${sha256Of(files['data/events.csv'])}.csv`), 'a table is never uploaded');
    assert.deepEqual(run.outcome.notSent, []);
  });

  test('when the push is too large, other data files go by pointer and tables never do', async () => {
    const files = { 'index.md': '# Hi\n' };
    for (const seed of [94, 95, 96]) files[`d${seed}.csv`] = bytesOf(200 * KB, seed);
    const code = collectionsReading({ one: { path: 'd94.csv' }, two: { path: 'd95.csv' } });
    const run = await preview(files, fakeCore(), 'ok', code);
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(pushedPaths(run.pushes[0]), ['d94.csv', 'd95.csv', 'd96.csv.ptr', 'index.md']);
  });

  test('tables that alone are too large for one push are refused before any upload', async () => {
    const files = { 'index.md': '# Hi\n', 'a.csv': bytesOf(300 * KB, 97), 'b.csv': bytesOf(300 * KB, 98) };
    const before = api.state.requests.length;
    const code = collectionsReading({ a: { path: 'a.csv' }, b: { path: 'b.csv' } });
    const run = await preview(files, fakeCore(), 'ok', code);
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /the tables of collections cannot/);
    assert.equal(api.state.requests.length, before);
    assert.deepEqual(run.pushes, []);
  });

  test('only the collections of the sent commit count: no untracked draft, no hidden definition', async () => {
    const big = bytesOf(600 * KB, 100);
    const other = bytesOf(300 * KB, 101);
    const files = { 'index.md': '# Hi\n', 'data/big.csv': big, 'data/other.csv': other };
    const hidden = collectionsReading({ '.draft': { path: 'data/other.csv' } });
    const fake = fakeCore();
    api.state.mode = 'ok';
    const cwd = await project(root, api.origin, files, hidden);
    // Untracked: the preview sends the committed code, so this draft is not part of it.
    await writeFiles(cwd, collectionsReading({ draft: { path: 'data/big.csv' } }));
    const io = { out: () => {}, err: () => {}, callerFor: () => fake.core };
    const env = { ...GIT_ENV, FOLIWAKE_SERVER: api.origin, FOLIWAKE_TOKEN: TOKEN, FOLIWAKE_CONFIG_DIR: root };
    const outcome = await previewProject({ cwd, env }, io);
    assert.equal(outcome.exit, 0, JSON.stringify(outcome.problems));
    assert.deepEqual(pushedPaths(fake.pushes[0]), ['data/big.csv.ptr', 'data/other.csv.ptr', 'index.md']);
    assert.ok(api.state.stored.has(`${sha256Of(big)}.csv`), 'the CSV went by upload, not inline');
  });

  test('a pointer that stands for a table is refused here, as the engine refuses it', async () => {
    const table = bytesOf(300 * KB, 99);
    const files = { 'index.md': '# Hi\n', 'data/events.csv.ptr': pointerOf(table, 'text/csv; charset=utf-8') };
    const run = await preview(files, fakeCore(), 'ok', collectionsReading({ events: { path: 'data/events.csv' } }));
    assert.equal(run.outcome.exit, 1);
    assert.match(run.err, /data\/events\.csv\.ptr: a table a collection reads cannot be a pointer/);
    assert.deepEqual(run.pushes, []);
  });

  test('two paths of one blob: the local copy of one stores it for both', async () => {
    const shared = bytesOf(300 * KB, 81);
    const run = await preview({ 'index.md': '# Hi\n', 'a.mp3.ptr': pointerOf(shared, 'audio/mpeg'), 'b.mp3': shared });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(pushedPaths(run.pushes[0]), ['a.mp3.ptr', 'b.mp3.ptr', 'index.md']);
    assert.ok(api.state.stored.has(`${sha256Of(shared)}.mp3`));
    assert.match(run.out, /Files sent by pointer: 2 \(0 already stored, 1 uploaded, 307200 bytes sent\)/);
  });

  test('a redirect from the files API is not followed: the bytes stay here', async () => {
    const other = await startFilesApi();
    api.state.elsewhere = other.origin;
    try {
      const run = await preview({ 'index.md': '# Hi\n', 'b.json': bytesOf(260 * KB, 92) }, fakeCore(), 'redirect');
      assert.equal(run.outcome.exit, 1);
      assert.match(run.err, /UPLOAD_REDIRECTED/);
      assert.deepEqual(run.pushes, []);
      assert.deepEqual(other.state.requests, []);
    } finally {
      await other.close();
    }
  });
  test('rate-limited uploads are sent again after the pause the server asks for', async () => {
    const local = bytesOf(50 * KB, 111);
    api.state.limited = 3;
    try {
      const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': local, 'a.mp3.ptr': pointerOf(local, 'audio/mpeg') });
      assert.equal(run.outcome.exit, 0, run.err);
      assert.equal(api.state.limited, 0);
      assert.ok(api.state.stored.has(`${sha256Of(local)}.mp3`));
    } finally {
      api.state.limited = 0;
    }
  });

  test('an upload still rate-limited after the bound stops with a clear error', async () => {
    const local = bytesOf(50 * KB, 112);
    api.state.limited = 1000;
    try {
      const run = await preview({ 'index.md': '# Hi\n', 'a.mp3': local, 'a.mp3.ptr': pointerOf(local, 'audio/mpeg') });
      assert.equal(run.outcome.exit, 1);
      assert.match(run.err, /RATE_LIMITED.*after 8 tries; wait a minute/);
      assert.deepEqual(run.pushes, []);
      assert.equal(api.state.limited, 1000 - 8);
    } finally {
      api.state.limited = 0;
    }
  });
});

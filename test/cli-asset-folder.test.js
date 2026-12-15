// `foliwake asset push`, `status` and `fetch` of @foliwake/cli against a fake files API: pointers beside large files,
// the hash cache, what the store has of each pointer, and the files back from the store, checked.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { installBeside } from '../packages/cli/dist/files/asset-fetch.js';
import { cacheableFile } from '../packages/cli/dist/files/local/hash-trust.js';
import { pointerBytes } from '../packages/cli/dist/files/pointer.js';
import { assetHome, writeFiles } from './helpers/asset-project.js';
import { TOKEN, escapedKeyRefusal, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const KB = 1024;
/** Longer than the hash cache's racy margin. */
const SETTLE_MS = 2300;
const bytesOf = (size, seed) => Buffer.alloc(size, seed);
const pointerOf = (bytes) => pointerBytes({ sha256: sha256Of(bytes), bytes: bytes.length, type: 'audio/mpeg' });

describe('the folder commands of foliwake asset', { timeout: 180_000 }, () => {
  let api;
  let home;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(async () => {
    api.reset();
    await rm(home.env.FOLIWAKE_CACHE_DIR, { recursive: true, force: true });
  });

  const store = (bytes) => api.state.stored.set(`${sha256Of(bytes)}.mp3`, bytes);
  const cachedPath = (bytes) => {
    const sha256 = sha256Of(bytes);
    return path.join(home.env.FOLIWAKE_CACHE_DIR, 'files', 'sha256', sha256.slice(0, 2), sha256);
  };

  describe('push', () => {
    test('large files and pointed files are stored, large files get pointers, small ones stay', async () => {
      const large = bytesOf(300 * KB, 1);
      const pointed = bytesOf(10 * KB, 2);
      const project = await home.folder({
        'content/large.mp3': large,
        'content/pointed.mp3': pointed,
        'content/pointed.mp3.ptr': pointerOf(pointed),
        'content/small.mp3': bytesOf(10, 3),
      });
      const run = await project.asset(['push']);
      assert.equal(run.code, 0, run.stderr);
      const sum = large.length + pointed.length;
      const reads = `${sum} bytes hashed, ${large.length} read again before writing pointers`;
      const counts = `2 of 2 file(s) stored; ${sum} bytes uploaded (read to send them); ${reads}.`;
      assert.equal(run.stdout, `wrote content/large.mp3.ptr\n${counts}\n`);
      assert.deepEqual(await project.text('content/large.mp3.ptr'), pointerOf(large).toString('utf8'));
      assert.equal(await project.has('content/small.mp3.ptr'), false);
      assert.deepEqual((await project.text('content/.gitignore')).split('\n'), ['/large.mp3', '/pointed.mp3', '']);

      const lower = await project.asset(['push', 'content', '--assets-over', '9', '--json']);
      assert.deepEqual(lower.json.written, ['content/small.mp3.ptr']);
      assert.equal(lower.json.outcomes.length, 3);
    });

    test('an unchanged file is not read again; --verify reads it', async (context) => {
      const large = bytesOf(300 * KB, 1);
      const project = await home.folder({ 'content/large.mp3': large });
      const absolute = path.join(project.cwd, 'content/large.mp3');
      if (!(await cacheableFile(absolute, await stat(absolute, { bigint: true })))) {
        return context.skip('the hash cache does not trust this file system');
      }
      await sleep(SETTLE_MS);
      const hashed = async (...flags) => (await project.asset(['push', '--json', ...flags])).json.hashed;
      assert.equal(await hashed(), large.length);
      assert.equal(await hashed(), 0);
      assert.equal(await hashed('--verify'), large.length);
    });

    test('the key is in no outcome of --json, also when the server sends it escaped', async () => {
      const project = await home.folder({ 'content/a.mp3': bytesOf(300 * KB, 6) });
      const text = escapedKeyRefusal();
      api.state.intercept = (request) => (request.includes('/parts/') ? { status: 422, text } : undefined);
      const run = await project.asset(['push', '--json']);
      assert.equal(run.json.outcomes[0].message, 'The key [redacted] may not.');
      assert.ok(!`${run.stdout}${run.stderr}`.includes(TOKEN));
    });

    test('what cannot be stored is named, gets no pointer, and the command exits 1', async () => {
      const refused = bytesOf(300 * KB, 5);
      const project = await home.folder({
        'content/changed.mp3': bytesOf(10, 1),
        'content/changed.mp3.ptr': pointerOf(bytesOf(10, 2)),
        'content/gone.mp3.ptr': pointerOf(bytesOf(10, 3)),
        'content/good.mp3': bytesOf(300 * KB, 4),
        'content/refused.mp3': refused,
      });
      const answer = { status: 'refused', code: 'FILES_NOT_ENABLED', message: 'No data files.' };
      api.state.batchAnswers.set(sha256Of(refused), [answer]);
      const run = await project.asset(['push']);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /^CONTENT_POINTER_MISMATCH: changed\.mp3 is not the file its pointer names/m);
      assert.match(run.stderr, /^gone\.mp3: its pointer names a file the site's store does not hold/m);
      assert.match(run.stderr, /^refused\.mp3: refused \(FILES_NOT_ENABLED\): No data files\./m);
      assert.match(run.stderr, /`foliwake site set --site docs files '\{\}'`/);
      assert.match(run.stdout, /^wrote content\/good\.mp3\.ptr\n1 of 3 file\(s\) stored;/);
      assert.equal(await project.has('content/refused.mp3.ptr'), false);
    });
  });

  describe('status', () => {
    test('what the store has of each pointer, the cache, and pages that link it; nothing is begun', async () => {
      const files = { present: 1, missing: 2, checking: 3, refused: 4 };
      const content = { 'content/p.md': '[Talk](./present.mp3)\n' };
      for (const [name, seed] of Object.entries(files)) {
        content[`content/${name}.mp3.ptr`] = pointerOf(bytesOf(10, seed));
      }
      const project = await home.folder(content);
      store(bytesOf(10, 1));
      api.state.batchAnswers.set(sha256Of(bytesOf(10, 3)), [{ status: 'verifying', retryAfter: 5 }]);
      const tooLarge = { status: 'refused', code: 'CONTENT_DATA_TOO_LARGE', message: 'Too large.' };
      api.state.batchAnswers.set(sha256Of(bytesOf(10, 4)), [tooLarge]);
      const cached = cachedPath(bytesOf(10, 1));
      await mkdir(path.dirname(cached), { recursive: true });
      await writeFile(cached, bytesOf(10, 1));
      const run = await project.asset(['status']);
      assert.equal(run.code, 0, run.stderr);
      const lines = [
        'checking.mp3: verifying; unused',
        'missing.mp3: missing; unused',
        'present.mp3: present; cached locally',
        'refused.mp3: refused (CONTENT_DATA_TOO_LARGE); unused',
      ];
      assert.equal(run.stdout, `${lines.join('\n')}\n`);
      assert.deepEqual(api.state.requests, ['POST /batch']);
    });

    test('a pointer that cannot be read: exit 1; no pointers: said, and nothing asked', async () => {
      const broken = await home.folder({ 'content/a.mp3.ptr': '{}\n' });
      const run = await broken.asset(['status']);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /a\.mp3\.ptr: Pointer a\.mp3\.ptr must have exactly the fields/);
      const empty = await home.folder({ 'content/p.md': '# Hi\n' });
      const none = await empty.asset(['status']);
      assert.deepEqual([none.code, none.stdout], [0, 'No pointers in this folder.\n']);
      assert.deepEqual(api.state.requests, []);
    });
  });

  describe('fetch', () => {
    const audio = bytesOf(150 * KB, 9);

    test('into the cache; with --beside also next to the pointer, ignored in git', async () => {
      store(audio);
      const project = await home.folder({ 'content/a.mp3.ptr': pointerOf(audio) });
      const first = await project.asset(['fetch']);
      assert.deepEqual([first.code, first.stdout], [0, 'a.mp3: downloaded\n'], first.stderr);
      assert.deepEqual(await readFile(cachedPath(audio)), audio);
      assert.equal(await project.has('content/a.mp3'), false);
      const beside = await project.asset(['fetch', '--beside']);
      assert.equal(beside.stdout, 'a.mp3: already cached, written beside its pointer\n');
      assert.deepEqual(await readFile(path.join(project.cwd, 'content/a.mp3')), audio);
      assert.equal(await project.text('content/.gitignore'), '/a.mp3\n');
      assert.equal(api.state.requests.length, 1, 'downloaded once');
    });

    test('other bytes than the pointer names are never kept', async () => {
      api.state.stored.set(`${sha256Of(audio)}.mp3`, bytesOf(audio.length, 8));
      const project = await home.folder({ 'content/a.mp3.ptr': pointerOf(audio) });
      const run = await project.asset(['fetch', '--beside']);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /the downloaded file is not [0-9a-f]{64} of \d+ bytes; nothing was kept/);
      assert.equal(await project.has('content/a.mp3'), false);
      await assert.rejects(readFile(cachedPath(audio)), { code: 'ENOENT' });
    });

    test('--file takes one; a different file beside the pointer is left as it is; both problems exit 1', async () => {
      store(audio);
      const pointer = pointerOf(audio);
      const project = await home.folder({ 'content/a.mp3.ptr': pointer, 'content/b.mp3.ptr': pointer });
      const one = await project.asset(['fetch', '--file', 'content/b.mp3', '--json']);
      assert.deepEqual(one.json, { fetched: [{ path: 'b.mp3', downloaded: true, beside: false }], problems: [] });
      const none = await project.asset(['fetch', '--file', 'content/c.mp3']);
      assert.equal(none.code, 1);
      assert.match(none.stderr, /content\/c\.mp3: no pointer stands for it/);
      const json = await project.asset(['fetch', '--file', 'content/c.mp3', '--json']);
      assert.equal(json.stderr, none.stderr, 'the problems are on stderr with --json too');
      assert.deepEqual(json.json.problems, ['content/c.mp3: no pointer stands for it']);
      await writeFiles(project.cwd, { 'content/a.mp3': 'mine' });
      const kept = await project.asset(['fetch', '--beside', '--file', 'content/a.mp3']);
      assert.equal(kept.code, 1);
      assert.match(kept.stderr, /a\.mp3: a different file is already there; it was left as it is/);
      assert.equal(await project.text('content/a.mp3'), 'mine');
    });

    test('a temporary file of that name that is there already is not touched', async () => {
      const project = await home.folder({ 'content/taken.tmp': 'somebody else', cached: audio });
      const absolute = path.join(project.cwd, 'content/a.mp3');
      const each = { path: 'a.mp3', absolute, pointer: { sha256: sha256Of(audio) } };
      const taken = path.join(project.cwd, 'content/taken.tmp');
      const listeners = process.listenerCount('SIGINT');
      const installing = installBeside(path.join(project.cwd, 'cached'), each, taken);
      assert.equal(process.listenerCount('SIGINT'), listeners, 'Ctrl-C removes it only once it is ours');
      await assert.rejects(installing, { code: 'EEXIST' });
      assert.equal(await project.text('content/taken.tmp'), 'somebody else');
      assert.equal(await project.has('content/a.mp3'), false);
    });

    test('a file the store does not have: its code, exit 1', async () => {
      const project = await home.folder({ 'content/a.mp3.ptr': pointerOf(audio) });
      const run = await project.asset(['fetch']);
      assert.equal(run.code, 1);
      assert.match(run.stderr, /FILE_NOT_STORED: The store does not hold this file\./);
    });
  });
});

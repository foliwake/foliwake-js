// `foliwake asset add` of @foliwake/cli against a fake files API: the pointer and the .gitignore line only after the
// server said the file is stored; parts, and the rest of them after an interruption; a server that checks the file
// after it stored it; refusals with the step that gets past them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { appendFile, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { pointerBytes } from '../packages/cli/dist/files/pointer.js';
import { assetHome } from './helpers/asset-project.js';
import { PART_BYTES, TOKEN, escapedKeyRefusal, sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { runCli } from './helpers/cli.js';

const FILE = 'content/a.mp3';
const POINTER = `${FILE}.ptr`;
const IGNORE = 'content/.gitignore';
const bytesOf = (size, seed) => Buffer.alloc(size, seed);
/** Three parts, the last one short. */
const LARGE = bytesOf(2 * PART_BYTES + 100, 7);
/** A small indexed file: a golden vector of the format. */
const INDEXED = readFileSync(new URL('./fixtures/indexed-file/vectors/string-row.fwix', import.meta.url));
const pointerText = (bytes, type = 'audio/mpeg') =>
  pointerBytes({ sha256: sha256Of(bytes), bytes: bytes.length, type }).toString('utf8');
const refused = (status, code, more = {}) => ({ status, body: { error: { code, message: `Said ${code}.`, ...more } } });

describe('foliwake asset add', { timeout: 180_000 }, () => {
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
  beforeEach(() => api.reset());

  const requests = (pattern) => api.state.requests.filter((request) => pattern.test(request));

  /** Nothing a failed add may leave: no pointer, no ignore rule. */
  async function assertNothingWritten(project, message) {
    assert.equal(await project.has(POINTER), false, message);
    assert.equal(await project.has(IGNORE), false, message);
  }

  test('a large file goes in parts; then its pointer and its .gitignore line are written', async () => {
    const project = await home.folder({ [FILE]: LARGE });
    const run = await project.asset(['add', FILE]);
    assert.equal(run.code, 0, run.stderr);
    const short = sha256Of(LARGE).slice(0, 12);
    assert.equal(run.stdout, `${POINTER}: ${short}… (${LARGE.length} bytes; ${LARGE.length} bytes sent)\n`);
    assert.match(run.stderr, new RegExp(`^Site docs on ${api.origin} \\(this folder's link\\)\n`));
    assert.deepEqual(api.state.stored.get(`${sha256Of(LARGE)}.mp3`), LARGE);
    assert.equal(await project.text(POINTER), pointerText(LARGE));
    assert.equal(await project.text(IGNORE), '/a.mp3\n');

    const again = await project.asset(['add', FILE]);
    assert.match(again.stdout, /already stored\)\n$/);
    assert.equal(requests(/parts/).length, 3, 'nothing is sent twice');
    assert.equal(await project.text(IGNORE), '/a.mp3\n', 'one line only');
  });

  test('--json: the answer on stdout, no progress', async () => {
    const project = await home.folder({ [FILE]: LARGE });
    const run = await project.asset(['add', FILE, '--json']);
    const sha256 = sha256Of(LARGE);
    const { length } = LARGE;
    const one = { file: FILE, pointer: POINTER, sha256, bytes: length, sent: length, ignored: true };
    assert.deepEqual(run.json, { added: [one] });
    assert.equal(run.stderr, `Site docs on ${api.origin} (this folder's link)\n`);
  });

  test('an interrupted upload leaves nothing, and the next run sends the rest only', async () => {
    const project = await home.folder({ [FILE]: LARGE });
    api.state.intercept = (request) => (/parts\/2$/.test(request) ? 'destroy' : undefined);
    const cut = await project.asset(['add', FILE]);
    assert.equal(cut.code, 1);
    assert.match(cut.stderr, /cannot be reached, or the connection broke.*what the server has is not sent again/);
    await assertNothingWritten(project);

    api.state.intercept = () => undefined;
    const again = await project.asset(['add', FILE]);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, new RegExp(`; ${LARGE.length - PART_BYTES} bytes sent\\)`));
    assert.equal(requests(/parts\/1$/).length, 1, 'the first part is not sent again');
    assert.equal(await project.text(POINTER), pointerText(LARGE));
  });

  test('a file that is stored before its check ends: the pointer waits for the end of the check', async () => {
    const verifying = { status: 'verifying', retryAfter: 0 };
    const busy = { status: 'unverified', code: 'FILE_CHECK_BUSY', message: 'Another file first.', retryAfter: 0 };
    const missing = { [FILE]: LARGE };
    for (const end of ['present', 'refused', 'unfinished']) {
      api.reset();
      const project = await home.folder(missing);
      const last = {
        present: { status: 'present' },
        refused: { status: 'refused', code: 'CONTENT_DATA_INVALID', message: 'Not a valid file.' },
        unfinished: { status: 'unverified', code: 'CHECK_UNFINISHED', message: 'Out of time.' },
      };
      api.state.completion = verifying;
      api.state.intercept = (request) => {
        if (!request.endsWith('/complete')) return;
        api.state.batchAnswers.set(sha256Of(LARGE), [busy, verifying, verifying, last[end]]);
      };
      const run = await project.asset(['add', FILE]);
      assert.equal(requests(/batch$/).length, 5, 'asked until the check ended');
      if (end === 'present') {
        assert.equal(run.code, 0, run.stderr);
        assert.equal(await project.text(POINTER), pointerText(LARGE));
        continue;
      }
      assert.equal(run.code, 1, end);
      const why = { refused: /CONTENT_DATA_INVALID: Not a valid file/, unfinished: /CHECK_UNFINISHED: Out of time/ };
      assert.match(run.stderr, why[end]);
      await assertNothingWritten(project, end);
    }
  });

  describe('Ctrl-C', () => {
    /** Ends the upload while the server holds an answer; what is left is checked, then it runs again. */
    async function interrupted(isHeld) {
      const project = await home.folder({ [FILE]: LARGE });
      let reached;
      const isReached = new Promise((resolve) => (reached = resolve));
      api.state.intercept = (request) => {
        if (!isHeld(request)) return undefined;
        reached();
        return 'hold';
      };
      const ended = await project.interrupt(['add', FILE], isReached);
      assert.equal(ended.signal, 'SIGINT', ended.stderr);
      assert.match(ended.stderr, /Stopped\. The same command goes on from here\.\n$/);
      await assertNothingWritten(project);
      assert.deepEqual((await readdir(path.join(project.cwd, 'content'))).sort(), ['a.mp3'], 'no temporary file');
      api.state.intercept = () => undefined;
      const before = api.state.requests.length;
      const again = await project.asset(['add', FILE]);
      assert.equal(again.code, 0, again.stderr);
      assert.equal(await project.text(POINTER), pointerText(LARGE));
      return { stdout: again.stdout, requests: api.state.requests.slice(before) };
    }

    test('during the upload: the project is as before, and the next run sends the rest', async () => {
      const again = await interrupted((request) => request.endsWith('parts/2'));
      const parts = again.requests.filter((request) => /parts/.test(request));
      assert.deepEqual(parts.map((request) => request.slice(-1)), ['2', '3']);
    });

    test('while the server checks the file: the next run sends nothing', async () => {
      api.state.completion = { status: 'verifying', retryAfter: 0 };
      let isStored = false;
      const onRequest = (request) => {
        if (request.endsWith('/complete')) isStored = true;
        return isStored && request.endsWith('/batch');
      };
      const again = await interrupted(onRequest);
      assert.match(again.stdout, /already stored\)\n$/);
      assert.deepEqual(again.requests, ['POST /batch']);
    });
  });

  test('a file that changes while it is uploaded gets no pointer', async () => {
    const project = await home.folder({ [FILE]: LARGE });
    api.state.intercept = async (request) => {
      if (request.endsWith('/complete')) await appendFile(path.join(project.cwd, FILE), 'more');
    };
    const run = await project.asset(['add', FILE]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /a\.mp3 changed while it was uploaded; no pointer written, run `asset add` again/);
    await assertNothingWritten(project);
  });

  test('a part that changed under way is refused by the whole file\'s SHA-256, and the output says why', async () => {
    const project = await home.folder({ [FILE]: LARGE });
    api.state.intercept = async (request) => {
      if (/parts\/1$/.test(request)) await writeFile(path.join(project.cwd, FILE), bytesOf(LARGE.length, 8));
    };
    const run = await project.asset(['add', FILE]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /UPLOAD_HASH_MISMATCH.*\nThe file changed while it was sent/);
    await assertNothingWritten(project);
  });

  test('nothing outside the project is read or written, also through a link', async () => {
    const outside = await home.folder({ 'content/b.mp3': LARGE });
    const project = await home.folder({ 'content/real.mp3': LARGE });
    await symlink(path.join(outside.cwd, 'content'), path.join(project.cwd, 'linked'));
    await symlink('real.mp3', path.join(project.cwd, 'content/link.mp3'));
    const other = path.join('..', path.basename(outside.cwd), 'content');
    const cases = [
      [path.join(other, 'b.mp3'), 2, /is outside this folder; run the command in the project it belongs to/],
      ['linked/b.mp3', 2, /linked\/b\.mp3 is outside this folder/],
      ['content/link.mp3', 1, /content\/link\.mp3 is not a regular file/],
    ];
    for (const [file, code, text] of cases) {
      const run = await project.asset(['add', file]);
      assert.equal(run.code, code, file);
      assert.match(run.stderr, text);
    }
    await symlink('content', path.join(project.cwd, 'inner'));
    for (const [folder, code] of [[other, 2], ['linked', 2], ['linked/', 2], ['inner', 1], ['inner/', 1]]) {
      for (const command of ['push', 'fetch', 'status']) {
        const run = await project.asset([command, folder]);
        assert.equal(run.code, code, `${command} ${folder}`);
        assert.match(run.stderr, /is outside this folder|is a symbolic link; name the folder itself/);
      }
    }
    assert.equal(await outside.has('content/b.mp3.ptr'), false);
    assert.equal(await outside.has('content/.gitignore'), false);
    assert.deepEqual(api.state.requests, []);
  });

  test('`..` after a link: the one file that was checked is sent, pointed to and ignored', async () => {
    const [meant, other] = [bytesOf(100, 2), bytesOf(100, 1)];
    const outside = await home.folder({ 'a.mp3': other, 'deep/x.txt': 'x' });
    const project = await home.folder({ 'sub/a.mp3': meant });
    await symlink(path.join(outside.cwd, 'deep'), path.join(project.cwd, 'sub/away'));
    const run = await project.asset(['add', 'sub/away/../a.mp3']);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^sub\/a\.mp3\.ptr: /);
    assert.deepEqual([...api.state.stored.values()], [meant]);
    assert.equal(await project.text('sub/a.mp3.ptr'), pointerText(meant));
    assert.equal(await outside.has('a.mp3.ptr'), false);
    const folder = await project.asset(['push', 'sub/away/..', '--assets-over', '9']);
    assert.equal(folder.code, 0, folder.stderr);
    assert.equal(await outside.has('a.mp3.ptr'), false);
  });

  test('the project is reached through a link to it: the same paths, and nothing is outside', async () => {
    const project = await home.folder({ [FILE]: bytesOf(100, 4) });
    const link = `${project.cwd}-link`;
    await symlink(project.cwd, link);
    const run = await runCli(['asset', 'add', path.join(link, FILE)], { cwd: link, env: home.env });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^content\/a\.mp3\.ptr: /);
  });

  test('a file that git ignores already changes no .gitignore', async () => {
    const project = await home.folder({ 'content/a.mp3': bytesOf(100, 5), '.gitignore': '*.mp3\n' }, { git: true });
    const run = await project.asset(['add', FILE, '--json']);
    assert.equal(run.json.added[0].ignored, false, run.stderr);
    assert.equal(await project.has(IGNORE), false);
    assert.equal(await project.has(POINTER), true);
  });

  test('a server whose check threads are all busy is asked again', async () => {
    const project = await home.folder({ [FILE]: LARGE });
    let left = 2;
    api.state.intercept = (request) => {
      if (!request.endsWith('/complete') || left === 0) return undefined;
      left -= 1;
      return refused(503, 'FILE_CHECK_BUSY', { retryAfter: 0 });
    };
    const run = await project.asset(['add', FILE]);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(requests(/complete$/).length, 3);
  });

  describe('an indexed file is checked on this computer before it is sent', () => {
    const NAME = 'content/b.fwix';
    const asked = () => requests(/PUT|parts|sessions/);

    test('a good one is sent; nothing is said about the check of a small file', async () => {
      const project = await home.folder({ [NAME]: INDEXED });
      const run = await project.asset(['add', NAME]);
      assert.equal(run.code, 0, run.stderr);
      assert.equal(run.stderr, `Site docs on ${api.origin} (this folder's link)\n`);
      assert.equal(await project.text(`${NAME}.ptr`), pointerText(INDEXED, 'application/vnd.foliwake.fwix'));
    });

    test('a damaged one is refused and nothing is sent; the other files go on', async () => {
      const damaged = Buffer.from(INDEXED);
      damaged[damaged.length - 40] ^= 1;
      const project = await home.folder({ [NAME]: damaged, [FILE]: bytesOf(100, 2) });
      const run = await project.asset(['add', NAME, FILE]);
      assert.equal(run.code, 1);
      const refusal = /Error: CONTENT_DATA_INVALID: content\/b\.fwix is not a valid indexed file \(DAMAGED\): .*/;
      assert.match(run.stderr, refusal);
      assert.match(run.stderr, /Nothing was sent\. Build the file again with `foliwake index build`/);
      assert.equal(await project.has(`${NAME}.ptr`), false);
      assert.equal(await project.has(POINTER), true);
      assert.deepEqual([...api.state.stored.keys()], [`${sha256Of(bytesOf(100, 2))}.mp3`]);
    });

    describe('over 64 MiB: the server is asked first', () => {
      const LARGE_BYTES = 64 * 1024 * 1024 + 1;
      // No indexed file at all: a check on this computer would refuse it.
      const large = Buffer.alloc(LARGE_BYTES);
      const answered = (answer) => api.state.batchAnswers.set(sha256Of(large), [answer]);

      test('one that the server has is not checked here', async () => {
        const project = await home.folder({ [NAME]: large });
        answered({ status: 'present' });
        api.state.stored.set(`${sha256Of(large)}.fwix`, large);
        const run = await project.asset(['add', NAME]);
        assert.equal(run.code, 0, run.stderr);
        assert.match(run.stdout, /already stored\)\n$/);
      });

      test('a damaged one that the server lacks is refused, and no upload is begun', async () => {
        const project = await home.folder({ [NAME]: large });
        answered({ status: 'missing' });
        const run = await project.asset(['add', NAME]);
        assert.equal(run.code, 1);
        assert.match(run.stderr, /CONTENT_DATA_INVALID: .* \(NOT_FWIX\)/);
        assert.deepEqual(api.state.requests, ['POST /batch']);
        assert.deepEqual(asked(), []);
      });
    });
  });

  describe('refusals leave nothing behind and say what to do', () => {
    async function refusedAdd(answer, live = { site_release: 'sr_1' }) {
      api.state.live = live;
      api.state.intercept = () => answer;
      const project = await home.folder({ 'content/b.fwix': INDEXED });
      const run = await project.asset(['add', 'content/b.fwix']);
      assert.equal(run.code, 1);
      assert.equal(run.stdout, '');
      assert.equal(await project.has('content/b.fwix.ptr'), false);
      return run.stderr;
    }
    const inBatch = (code) => {
      const objects = [{ sha256: sha256Of(INDEXED), status: 'refused', code, message: `Said ${code}.` }];
      return { status: 200, body: { objects } };
    };

    test('a site before its first code release', async () => {
      const text = await refusedAdd(refused(409, 'SITE_NOT_ADOPTED'), null);
      assert.match(text, /SITE_NOT_ADOPTED: Site docs has no code release yet, and the first one sets up its store/);
      assert.match(text, /`foliwake code prepare --site docs`.*`foliwake site create <id>`/);
    });

    test('the same code on a site with a release names the other step', async () => {
      const text = await refusedAdd(refused(409, 'SITE_NOT_ADOPTED'));
      assert.match(text, /`foliwake site adopt --site docs`/);
      assert.doesNotMatch(text, /no code release yet/);
    });

    test('a kind, a size, a key, a server', async () => {
      const off = await refusedAdd(inBatch('FILES_NOT_ENABLED'));
      assert.ok(off.includes(`\`foliwake site set --site docs files '{"allow":["indexed"]}'\``), off);
      assert.match(await refusedAdd(inBatch('FILE_KIND_NOT_ALLOWED')), /adds "indexed" to the kinds in `files\.allow`/);
      const large = await refusedAdd(inBatch('CONTENT_DATA_TOO_LARGE'));
      assert.match(large, /Error: content\/b\.fwix: CONTENT_DATA_TOO_LARGE: Said CONTENT_DATA_TOO_LARGE\./);
      assert.match(await refusedAdd(refused(401, 'TOKEN_INVALID')), /Sign in with `foliwake login http/);
      assert.match(await refusedAdd(refused(403, 'KEY_FORBIDS')), /not a CI key/);
      const older = await refusedAdd(refused(404, 'NOT_FOUND'));
      const echoed = { status: 403, body: { error: { code: 'ROLE_FORBIDS', message: `The key ${TOKEN} may not.` } } };
      const safe = await refusedAdd(echoed);
      assert.match(safe, /The key \[redacted\] may not\./);
      assert.ok(!safe.includes(TOKEN));
      const escaped = await refusedAdd({ status: 403, text: escapedKeyRefusal() });
      assert.match(escaped, /The key \[redacted\] may not\./);
      assert.ok(!escaped.includes(TOKEN));
      assert.match(older, /has no files API: its Foliwake engine is older than this command\. Update the server\./);
    });
  });

  test('files it cannot take: no request', async () => {
    const project = await home.folder({ 'content/page.md': '# Hi\n' });
    const page = await project.asset(['add', 'content/page.md']);
    assert.match(page.stderr, /content\/page\.md is not a data file of a kind Foliwake knows/);
    const none = await project.asset(['add', 'content/none.mp3']);
    assert.match(none.stderr, /content\/none\.mp3 does not exist/);
    assert.deepEqual([page.code, none.code], [1, 2]);
    assert.deepEqual(api.state.requests, []);
  });

  describe('where it goes', () => {
    const named = (run) => run.stderr.split('\n')[0];

    test('--site and --server; each is named with what chose it', async () => {
      const project = await home.folder({ [FILE]: bytesOf(10, 3) }, { linked: false });
      const env = await project.asset(['add', FILE, '--site', 'docs']);
      assert.equal(named(env), `Site docs (--site) on ${api.origin} (FOLIWAKE_SERVER)`);
      const flags = await project.asset(['add', FILE, '--site', 'docs', '--server', api.origin]);
      assert.equal(named(flags), `Site docs (--site) on ${api.origin} (--server)`);
    });

    test('a command line without a file, a site, a server or a sign-in: exit 2, nothing asked', async () => {
      const project = await home.folder({ [FILE]: bytesOf(10, 3) }, { linked: false });
      const noServer = { FOLIWAKE_SERVER: '', FOLIWAKE_TOKEN: '' };
      const runs = [
        [await project.asset(['add']), /Name the files to add/],
        [await project.asset(['add', FILE]), /Name the site: --site <id>/],
        [await project.asset(['add', FILE, '--site', 'docs'], noServer), /Name a server: --server <url>/],
        [await project.asset(['add', FILE, '--site', 'docs'], { FOLIWAKE_TOKEN: '' }), /not signed in to http/],
      ];
      for (const [run, text] of runs) {
        assert.equal(run.code, 2, run.stderr);
        assert.match(run.stderr, text);
      }
      assert.deepEqual(api.state.requests, []);
    });

    test('a project folder that is not linked never picks the default server', async () => {
      const project = await home.folder({ [FILE]: bytesOf(10, 3), 'foliwake.config.json': '{}' }, { linked: false });
      const run = await project.asset(['add', FILE, '--site', 'docs'], { FOLIWAKE_SERVER: '' });
      assert.equal(run.code, 2);
      assert.match(run.stderr, /not linked to a site, and `foliwake asset add` works on a site of a server/);
      assert.deepEqual(api.state.requests, []);
    });
  });

  test('the command reference lists the four commands', async () => {
    const run = await runCli(['asset', '--help']);
    for (const name of ['add', 'push', 'status', 'fetch']) assert.match(run.stdout, new RegExp(`asset ${name} `));
  });
});

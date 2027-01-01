// The end of one file never ends the others: what `asset push`, `preview`, `asset add` and `asset fetch` make of each
// refusal and failure of the files API (the codes of the engine's docs/contracts/files-api.md), and which failures are
// the server's and end the command.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { ensureBlobs, outcomeLine } from '../packages/cli/dist/files/ensure-blobs.js';
import { folderPointers } from '../packages/cli/dist/files/assets.js';
import { HeldFile } from '../packages/cli/dist/files/held-file.js';
import { planFolder } from '../packages/cli/dist/files/folder-plan.js';
import { pointerBytes } from '../packages/cli/dist/files/pointer.js';
import { assetHome } from './helpers/asset-project.js';
import { PART_BYTES, SITE, TOKEN, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const LIMIT_MS = 600;
const MIB = 1024 * 1024;
/** Three parts of the fake server. */
const BYTES = 2 * PART_BYTES + 100;
const VERIFYING = { status: 'verifying', retryAfter: 0 };
const DAMAGED = { code: 'CONTENT_DATA_INVALID', message: 'Damaged.' };

const bytesOf = (size, seed) => Buffer.alloc(size, seed);
const pointerOf = (bytes) => pointerBytes({ sha256: sha256Of(bytes), bytes: bytes.length, type: 'audio/mpeg' });
const said = (status, code, more = {}) => ({ status, body: { error: { code, message: `Said ${code}.`, ...more } } });

describe('one file that fails, between two others', { timeout: 180_000 }, () => {
  let api;
  let home;
  let root;
  const blobs = {};
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-outcomes-'));
    for (const [index, name] of ['first', 'middle', 'last', 'small'].entries()) {
      const bytes = bytesOf(name === 'small' ? 1000 : BYTES, index + 1);
      const place = path.join(root, `${name}.mp3`);
      await writeFile(place, bytes);
      const local = await HeldFile.at(place);
      const sha256 = sha256Of(bytes);
      blobs[name] = { path: `${name}.mp3`, sha256, bytes: bytes.length, ext: 'mp3', local, pointed: false };
    }
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(() => api.reset());

  const requests = (pattern) => api.state.requests.filter((request) => pattern.test(request));
  const clientWith = (more) => ({ origin: api.origin, site: SITE, token: TOKEN, pollMs: 5, ...more });
  const isStored = ({ sha256, ext }) => api.state.stored.has(`${sha256}.${ext}`);

  /** Pushes first, `middle` and last; the two others must be stored, whatever the middle one ends with. */
  async function middleOf(middle = blobs.middle, more = {}) {
    const { outcomes, sent } = await ensureBlobs(clientWith(more), [blobs.first, middle, blobs.last]);
    assert.deepEqual([outcomes[0].state, outcomes[2].state], ['uploaded', 'uploaded']);
    assert.ok(isStored(blobs.first) && isStored(blobs.last));
    return { ...outcomes[1], total: sent };
  }

  /** Whether a request is the upload batch of the middle file, or one of a session of it. */
  function isOfMiddle(request, body) {
    const { sha256 } = blobs.middle;
    if (request.endsWith('/batch')) return body.includes('"upload"') && body.includes(sha256);
    const id = /up_\d+/.exec(request)?.[0];
    return api.state.sessions.get(id)?.key.startsWith(sha256) ?? false;
  }

  /** Answers `answer` to the requests of the middle file that match. */
  function answerMiddle(pattern, answer, times = Infinity) {
    let left = times;
    api.state.intercept = (request, body) => {
      if (!isOfMiddle(request, body) || !pattern.test(request) || left === 0) return undefined;
      left -= 1;
      return typeof answer === 'function' ? answer(request) : answer;
    };
  }

  const COMPLETE = /\/complete$/;
  const PART = /\/parts\/2$/;

  describe('by its code', () => {
    const cases = [
      // The server refuses the file, also where its session is over already.
      ['refused', COMPLETE, 422, 'UPLOAD_HASH_MISMATCH'],
      ['refused', COMPLETE, 422, 'FILE_KIND_NOT_ALLOWED'],
      ['refused', COMPLETE, 409, 'CONTENT_DATA_INVALID'],
      ['refused', COMPLETE, 409, 'CONTENT_DATA_TOO_LARGE'],
      ['refused', COMPLETE, 409, 'FILE_STORED_DIFFERENT'],
      ['refused', COMPLETE, 410, 'CONTENT_DATA_INVALID'],
      ['refused', PART, 410, 'FILES_NOT_ENABLED'],
      // No verdict, and nothing against the file.
      ['unverified', COMPLETE, 503, 'FILE_CHECK_TIMEOUT'],
      ['unverified', COMPLETE, 503, 'FILE_CHECK_FAILED'],
      ['unverified', COMPLETE, 503, 'FILE_CHECK_BUSY'],
      // Its session, or a request with its bytes, came to nothing.
      ['failed', COMPLETE, 409, 'UPLOAD_OBJECT_MISSING'],
      ['failed', COMPLETE, 409, 'UPLOAD_INCOMPLETE'],
      ['failed', COMPLETE, 409, 'UPLOAD_COMPLETE'],
      ['failed', PART, 409, 'SPOOL_FULL'],
      ['failed', PART, 409, 'UPLOAD_STORE_CHANGED'],
      ['failed', PART, 400, 'PART_SIZE_INVALID'],
      ['failed', PART, 400, 'BODY_INCOMPLETE'],
      ['failed', PART, 404, 'UPLOAD_UNKNOWN'],
      ['failed', PART, 413, 'HTTP_ERROR'],
      ['failed', PART, 410, 'UPLOAD_TAKEN_OVER'],
      ['failed', PART, 410, 'UPLOAD_GONE'],
      ['failed', /\/batch$/, 429, 'UPLOAD_BUSY'],
    ];
    for (const [state, pattern, status, code] of cases) {
      test(`${status} ${code}: ${state}`, async () => {
        answerMiddle(pattern, said(status, code));
        const middle = await middleOf(undefined, { maxWaitMs: LIMIT_MS });
        assert.deepEqual([middle.state, middle.code, middle.message], [state, code, `Said ${code}.`]);
      });
    }

    test('conflicts that never end, and parts that are always rejected: a bounded number of tries', async () => {
      const conflict = said(409, 'UPLOAD_CONFLICT');
      for (const [pattern, answer] of [
        [COMPLETE, conflict],
        [PART, conflict],
        [PART, said(422, 'PART_REJECTED')],
      ]) {
        api.reset();
        answerMiddle(pattern, answer);
        const middle = await middleOf();
        assert.equal(middle.state, 'failed');
        assert.match(middle.code, /^UPLOAD_(CONFLICT|NO_PROGRESS)$/);
      }
    });

    test('another upload of the file that never ends', async () => {
      api.state.batchAnswers.set(blobs.middle.sha256, [{ status: 'missing' }]);
      const objects = [{ sha256: blobs.middle.sha256, status: 'uploading', retryAfter: 0 }];
      answerMiddle(/\/batch$/, { status: 200, body: { objects } });
      const middle = await middleOf(undefined, { maxWaitMs: LIMIT_MS });
      assert.deepEqual([middle.state, middle.code], ['failed', 'UPLOAD_WAIT_TIMEOUT']);
    });

    test('a server whose settings or storage changed meanwhile is asked again', async () => {
      for (const code of ['STORAGE_MOVED', 'FILES_SETTINGS_CHANGED']) {
        api.reset();
        answerMiddle(COMPLETE, said(503, code), 1);
        assert.equal((await middleOf()).state, 'uploaded', code);
      }
    });

    test('what is wrong with the server, the site or the sign-in ends the command', async () => {
      const fatal = [
        [401, 'TOKEN_INVALID'],
        [403, 'KEY_FORBIDS'],
        [409, 'SITE_NOT_ADOPTED'],
        [409, 'SITE_BINDING_CONFLICT'],
        [503, 'STORE_UNSUPPORTED'],
        [503, 'STORAGE_MOVED'],
        [500, 'INTERNAL'],
      ];
      for (const [status, code] of fatal) {
        api.reset();
        answerMiddle(COMPLETE, said(status, code));
        await assert.rejects(middleOf(), { code }, code);
        assert.equal(isStored(blobs.last), false);
      }
      api.reset();
      answerMiddle(COMPLETE, 'destroy');
      await assert.rejects(middleOf(), TypeError);
    });
  });

  describe('a refusal of a session that is complete', () => {
    test('a conflict, then the code of the check: the file is refused, with the bytes it sent', async () => {
      const answers = [said(409, 'UPLOAD_CONFLICT'), said(409, 'CONTENT_DATA_INVALID')];
      answerMiddle(COMPLETE, () => answers.shift());
      const middle = await middleOf();
      assert.deepEqual([middle.state, middle.code], ['refused', 'CONTENT_DATA_INVALID']);
      assert.equal(middle.sent, BYTES);
      assert.equal(middle.total, 3 * BYTES);
    });

    test('a session that ended with a refusal is not begun again', async () => {
      answerMiddle(COMPLETE, said(410, 'CONTENT_DATA_INVALID'));
      assert.equal((await middleOf()).state, 'refused');
      assert.equal(api.state.sessionsBegun, 3);
      assert.equal(requests(PART).length, 3, 'nothing is sent twice');
    });
  });

  describe('the time for the check of a large file runs out', () => {
    const SHA256 = 'a'.repeat(64);
    const PARTS = 7;
    /** All of its parts are on the server, so its bytes are never read here, and it stays as it is. */
    const local = { place: '/none', confirm: async () => undefined };
    const large = { path: 'large.fwix', sha256: SHA256, bytes: 100 * MIB, ext: 'fwix', local, pointed: false };
    const HREF = '/uploads/up_99';

    /** The large file is at its completion; `answers`: what its session and a second batch say. */
    function atCompletion({ complete, session, again }) {
      let asked = 0;
      let batches = 0;
      const href = `${api.origin}/api/sites/${SITE}/files${HREF}`;
      const upload = { href, partBytes: 16 * MIB, nextPart: PARTS + 1, parts: PARTS };
      api.state.intercept = (request, body) => {
        if (request === `POST ${HREF}/complete`) return complete;
        if (request === `GET ${HREF}`) {
          asked += 1;
          return (asked > 1 && session) || { status: 200, body: { nextPart: PARTS + 1 } };
        }
        if (!request.endsWith('/batch') || !body.includes(SHA256) || !body.includes('"upload"')) return undefined;
        batches += 1;
        if (batches > 1 && again) return again;
        return { status: 200, body: { objects: [{ sha256: SHA256, status: 'missing', upload }] } };
      };
    }

    const conflict = said(409, 'UPLOAD_CONFLICT');
    const cases = {
      'a completion without an answer': { complete: 'hold' },
      'conflicts of the completion': { complete: conflict, more: { pollMs: 250 } },
      'a pause of the recovery longer than the time': { complete: conflict, more: { pollMs: 60_000 } },
      'a question of the recovery without an answer': { complete: conflict, session: 'hold' },
      'a lost answer, and no pause is left': { complete: 'destroy', more: { pollMs: 60_000 } },
      'a lost answer, and the server is silent': { complete: 'destroy', again: 'hold' },
      'a session that is over, and the server is silent': { complete: said(410, 'UPLOAD_GONE'), again: 'hold' },
      'a server that stops answering within the time': { complete: 'hold', more: { maxWaitMs: 60_000, answerMs: 100 } },
    };
    for (const [name, { more, ...answers }] of Object.entries(cases)) {
      test(name, async () => {
        atCompletion(answers);
        const middle = await middleOf(large, { maxWaitMs: LIMIT_MS, ...more });
        assert.deepEqual([middle.state, middle.code], ['unverified', 'FILE_CHECK_WAIT_TIMEOUT']);
        assert.match(middle.message, /Run the same command again/);
      });
    }

    test('the first question about a stored file without a copy here has no answer', async () => {
      api.state.batchAnswers.set(SHA256, [{ status: 'unverified' }]);
      atCompletion({});
      const { intercept } = api.state;
      api.state.intercept = (request, body) =>
        body.includes(SHA256) && body.includes('"upload"') ? 'hold' : intercept(request, body);
      const middle = await middleOf({ ...large, local: null, pointed: true }, { maxWaitMs: LIMIT_MS });
      assert.deepEqual([middle.state, middle.code], ['unverified', 'FILE_CHECK_WAIT_TIMEOUT']);
    });

    test('a refusal in time stays a refusal, and an unfinished check stays one', async () => {
      atCompletion({ complete: said(409, 'CONTENT_DATA_INVALID') });
      assert.equal((await middleOf(large, { maxWaitMs: LIMIT_MS })).code, 'CONTENT_DATA_INVALID');
      api.reset();
      const unfinished = { status: 'unverified', code: 'CHECK_UNFINISHED', message: 'Out of time.' };
      atCompletion({ complete: { status: 200, body: unfinished } });
      const middle = await middleOf(large, { maxWaitMs: LIMIT_MS });
      assert.deepEqual([middle.state, middle.code], ['unverified', 'CHECK_UNFINISHED']);
    });
  });

  describe('a check that runs already when the file is here', () => {
    function operationsOfMiddle() {
      const operations = [];
      api.state.intercept = (_request, body) => {
        if (!body.includes(blobs.middle.sha256)) return;
        operations.push(JSON.parse(body.toString()).operation);
      };
      return operations;
    }

    test('its refusal is heard with `check` only: no other check is begun', async () => {
      const operations = operationsOfMiddle();
      const refusal = { status: 'refused', ...DAMAGED };
      api.state.batchAnswers.set(blobs.middle.sha256, [VERIFYING, VERIFYING, refusal]);
      const middle = await middleOf();
      assert.deepEqual([middle.state, middle.code], ['refused', 'CONTENT_DATA_INVALID']);
      assert.deepEqual(operations, ['check', 'check', 'check']);
    });

    test('accepted: stored before, nothing sent', async () => {
      const operations = operationsOfMiddle();
      api.state.batchAnswers.set(blobs.middle.sha256, [VERIFYING, { status: 'unverified' }, { status: 'present' }]);
      const middle = await middleOf();
      assert.deepEqual([middle.state, middle.total], ['present', 2 * BYTES]);
      assert.deepEqual(operations, ['check', 'check', 'check']);
    });

    test('a file that is gone from the store then is sent', async () => {
      const operations = operationsOfMiddle();
      api.state.batchAnswers.set(blobs.middle.sha256, [VERIFYING, { status: 'missing' }]);
      assert.equal((await middleOf()).state, 'uploaded');
      assert.deepEqual(operations, ['check', 'check', 'upload']);
    });
  });

  describe('the bytes sent of a file that is not accepted', () => {
    /** The middle file is sent whole; its check then ends with `end`. */
    function checkedAfterwards(end) {
      const { sha256 } = blobs.middle;
      answerMiddle(COMPLETE, () => {
        api.state.batchAnswers.set(sha256, [end]);
        return { status: 200, body: VERIFYING };
      });
    }

    test('refused, or without a verdict, after the upload', async () => {
      const ends = {
        refused: { status: 'refused', ...DAMAGED },
        unverified: { status: 'unverified', code: 'CHECK_UNFINISHED', message: 'Out of time.' },
      };
      for (const [state, end] of Object.entries(ends)) {
        api.reset();
        checkedAfterwards(end);
        const middle = await middleOf();
        assert.deepEqual([middle.state, middle.sent, middle.total], [state, BYTES, 3 * BYTES]);
        assert.ok(outcomeLine(middle).endsWith(`(${BYTES} bytes sent)`), outcomeLine(middle));
      }
    });

    test('a whole file that is refused after it was read, and one that was refused before', async () => {
      api.state.intercept = (request) => (request.startsWith('PUT') ? said(422, DAMAGED.code) : undefined);
      const { outcomes, sent } = await ensureBlobs(clientWith(), [blobs.small]);
      assert.deepEqual([outcomes[0].state, outcomes[0].sent, sent], ['refused', 1000, 1000]);
      api.reset();
      api.state.batchAnswers.set(blobs.small.sha256, [{ status: 'refused', ...DAMAGED }]);
      const before = await ensureBlobs(clientWith(), [blobs.small]);
      assert.equal('sent' in before.outcomes[0], false);
      assert.equal(before.sent, 0);
    });

    test('a whole file whose check gave no verdict after it was read', async () => {
      for (const code of ['FILE_CHECK_TIMEOUT', 'FILE_CHECK_FAILED']) {
        api.reset();
        api.state.intercept = (request) => (request.startsWith('PUT') ? said(503, code) : undefined);
        const { outcomes, sent } = await ensureBlobs(clientWith(), [blobs.small]);
        const { state, code: told, sent: own } = outcomes[0];
        assert.deepEqual([state, told, own, sent], ['unverified', code, 1000, 1000]);
      }
    });
  });

  describe('a pointer that cannot be read, between two others', () => {
    const contents = { a: bytesOf(20, 21), b: bytesOf(20, 22), c: bytesOf(20, 23) };
    const POINTER = 'content/b.mp3.ptr';
    const IS_FOLDER = /^b\.mp3\.ptr: is a folder, not a pointer file/;

    /** How the pointer of b cannot be read, and how its problem begins. */
    const ways = {
      'no permission': [(file) => chmod(file, 0), /^b\.mp3\.ptr: EACCES/],
      'an empty folder': [(file) => rm(file).then(() => mkdir(file)), IS_FOLDER],
      'a folder with a file': [
        async (file) => {
          await rm(file);
          await mkdir(file);
          await writeFile(path.join(file, 'x.txt'), 'x');
        },
        IS_FOLDER,
      ],
    };
    /** What each command tells of the two others. */
    const commands = {
      fetch: ({ fetched }) => fetched.map((each) => each.path),
      status: ({ states }) => states.filter((each) => each.store === 'present').map((each) => each.path),
      push: ({ outcomes }) => outcomes.filter((each) => each.state === 'present').map(({ blob }) => blob.path),
    };

    for (const [way, [breakPointer, problem]] of Object.entries(ways)) {
      for (const [command, pathsOf] of Object.entries(commands)) {
        test(`${command}: ${way}`, async (context) => {
          if (way === 'no permission' && process.getuid?.() === 0) return context.skip('root reads every file');
          const files = Object.entries(contents).map(([name, bytes]) => [`content/${name}.mp3.ptr`, pointerOf(bytes)]);
          for (const bytes of Object.values(contents)) api.state.stored.set(`${sha256Of(bytes)}.mp3`, bytes);
          const project = await home.folder(Object.fromEntries(files));
          await breakPointer(path.join(project.cwd, POINTER));
          const run = await project.asset([command, '--json']);
          assert.equal(run.code, 1, run.stderr);
          assert.deepEqual(pathsOf(run.json), ['a.mp3', 'c.mp3']);
          assert.equal(run.json.problems.length, 1);
          assert.match(run.json.problems[0], problem);
          assert.ok(run.stderr.split('\n').includes(run.json.problems[0]), run.stderr);
        });
      }
    }

    test('it vanished after the folder was listed', async () => {
      const listed = [];
      for (const name of ['a', 'b', 'c']) {
        const absolute = path.join(root, `${name}.mp3.ptr`);
        if (name !== 'b') await writeFile(absolute, pointerOf(contents[name]));
        listed.push({ path: `${name}.mp3.ptr`, absolute, size: 100 });
      }
      const { pointers, problems } = await folderPointers(listed);
      const plan = await planFolder(listed, 1000);
      for (const paths of [pointers, plan.blobs])
        assert.deepEqual(
          paths.map((each) => each.path),
          ['a.mp3', 'c.mp3'],
        );
      for (const lines of [problems, plan.problems]) {
        assert.equal(lines.length, 1);
        assert.match(lines[0], /^b\.mp3\.ptr: ENOENT/);
      }
    });

    test('status: a page that cannot be read', async (context) => {
      if (process.getuid?.() === 0) return context.skip('root reads every file');
      const project = await home.folder({ 'content/a.mp3.ptr': pointerOf(contents.a), 'content/p.md': '[A](a.mp3)\n' });
      await chmod(path.join(project.cwd, 'content/p.md'), 0);
      const run = await project.asset(['status', '--json']);
      assert.equal(run.code, 1);
      const states = run.json.states.map((each) => [each.path, each.unused]);
      assert.deepEqual(states, [['a.mp3', false]], 'that page may link it, so it is not called unused');
      assert.match(run.json.problems[0], /^p\.md: EACCES/);
    });
  });

  test('a file that changed since it was hashed, or is gone', async () => {
    const changed = { ...blobs.middle, sha256: 'b'.repeat(64), bytes: 1000, local: blobs.small.local };
    const middle = await middleOf(changed);
    assert.equal(middle.state, 'failed');
    assert.equal(outcomeLine(middle), 'middle.mp3: not stored: changed since it was hashed; run the command again');
    api.reset();
    const place = path.join(root, 'gone.mp3');
    await writeFile(place, 'x');
    const local = await HeldFile.at(place);
    await rm(place);
    const gone = await middleOf({ ...changed, local });
    assert.match(outcomeLine(gone), /^middle\.mp3: not stored: .*gone\.mp3 changed since it was read/);
  });

  describe('a question about many files that has no verdict on one', () => {
    /** The server answers every request about the middle file without a verdict. */
    const noVerdictOn = (sha256) => {
      api.state.intercept = (request, body) =>
        request.endsWith('/batch') && body.includes(sha256) ? said(503, 'FILE_CHECK_TIMEOUT') : undefined;
    };

    test('push: the others are stored, and the file is not sent', async () => {
      noVerdictOn(blobs.middle.sha256);
      const middle = await middleOf();
      assert.deepEqual([middle.state, middle.code], ['unverified', 'FILE_CHECK_TIMEOUT']);
      assert.equal(middle.total, 2 * BYTES);
    });

    test('status: the others are reported', async () => {
      const files = Object.fromEntries([1, 2, 3].map((n) => [`content/${n}.mp3.ptr`, pointerOf(bytesOf(10, n))]));
      const project = await home.folder(files);
      noVerdictOn(sha256Of(bytesOf(10, 2)));
      const run = await project.asset(['status']);
      assert.equal(run.code, 0, run.stderr);
      const lines = ['1.mp3: missing', '2.mp3: unverified (FILE_CHECK_TIMEOUT)', '3.mp3: missing'];
      assert.equal(run.stdout, lines.map((line) => `${line}; unused\n`).join(''));
    });
  });

  describe('the commands', () => {
    const contents = { a: bytesOf(BYTES * 3, 11), b: bytesOf(BYTES * 3, 12), c: bytesOf(BYTES * 3, 13) };
    const files = Object.fromEntries(Object.entries(contents).map(([name, bytes]) => [`content/${name}.mp3`, bytes]));
    const size = contents.b.length;
    const refuseB = () => {
      api.state.intercept = (request) => {
        const id = /(up_\d+)\/complete$/.exec(request)?.[1];
        if (!api.state.sessions.get(id)?.key.startsWith(sha256Of(contents.b))) return undefined;
        api.state.sessions.delete(id);
        return said(409, 'CONTENT_DATA_INVALID');
      };
    };

    test('push: the refusal, the pointers of the others, and all bytes sent, in text and JSON', async () => {
      refuseB();
      const project = await home.folder(files);
      const run = await project.asset(['push']);
      assert.equal(run.code, 1);
      const line = `b.mp3: refused (CONTENT_DATA_INVALID): Said CONTENT_DATA_INVALID. (${size} bytes sent)`;
      assert.ok(run.stderr.split('\n').includes(line), run.stderr);
      assert.match(run.stdout, new RegExp(`^wrote content/a\\.mp3\\.ptr\nwrote content/c\\.mp3\\.ptr\n2 of 3 file`));
      assert.match(run.stdout, new RegExp(`; ${3 * size} bytes uploaded`));
      const { json } = await project.asset(['push', '--json']);
      assert.equal(json.sent, size, 'only the refused file is sent again');
      assert.deepEqual(
        json.outcomes.map(({ state, sent }) => [state, sent]),
        [
          ['present', undefined],
          ['refused', size],
          ['present', undefined],
        ],
      );
    });

    test('add: the others are added, and the refusal is told with its bytes', async () => {
      refuseB();
      const project = await home.folder(files);
      const run = await project.asset(['add', ...Object.keys(files), '--json']);
      assert.equal(run.code, 1);
      assert.deepEqual(
        run.json.added.map(({ file }) => file),
        ['content/a.mp3', 'content/c.mp3'],
      );
      const problem = 'content/b.mp3: CONTENT_DATA_INVALID: Said CONTENT_DATA_INVALID.';
      const code = 'CONTENT_DATA_INVALID';
      assert.deepEqual(run.json.failed, [{ file: 'content/b.mp3', problem, code, sent: size }]);
      assert.ok(run.stderr.includes(`Error: ${problem}\ncontent/b.mp3: ${size} bytes sent.\n`), run.stderr);
      assert.equal(await project.has('content/b.mp3.ptr'), false);
      assert.equal(await project.has('content/c.mp3.ptr'), true);
    });

    test('add: a server that refuses the sign-in is asked once', async () => {
      api.state.intercept = () => said(401, 'TOKEN_INVALID');
      const project = await home.folder(files);
      const run = await project.asset(['add', ...Object.keys(files)]);
      assert.equal(run.code, 1);
      assert.equal(api.state.requests.length, 1);
    });

    test('fetch: one file is not stored, one is not accepted; the others come', async () => {
      const pointers = Object.entries(contents).map(([name, bytes]) => [`content/${name}.mp3.ptr`, pointerOf(bytes)]);
      const other = { 'content/d.mp3.ptr': pointerOf(bytesOf(20, 14)) };
      const project = await home.folder({ ...Object.fromEntries(pointers), ...other });
      for (const name of ['a', 'c']) api.state.stored.set(`${sha256Of(contents[name])}.mp3`, contents[name]);
      const isD = (request) => request.includes(sha256Of(bytesOf(20, 14)));
      api.state.intercept = (request) => (isD(request) ? said(409, 'FILE_NOT_VERIFIED') : undefined);
      const run = await project.asset(['fetch', '--json']);
      assert.equal(run.code, 1);
      assert.deepEqual(
        run.json.fetched.map((each) => each.path),
        ['a.mp3', 'c.mp3'],
      );
      assert.deepEqual(run.json.problems, [
        'b.mp3: FILE_NOT_STORED: The store does not hold this file.',
        'd.mp3: FILE_NOT_VERIFIED: Said FILE_NOT_VERIFIED.',
      ]);
      assert.match(run.stderr, /Error: d\.mp3: FILE_NOT_VERIFIED.*\n`foliwake asset push` has the server check it/);
    });

    test('push: a file that cannot be read, and an ignore rule that cannot be written', async (context) => {
      if (process.getuid?.() === 0) return context.skip('root reads every file');
      const project = await home.folder({ ...files, 'content/deep/d.mp3': bytesOf(BYTES * 3, 15) });
      await mkdir(path.join(project.cwd, 'content/deep/.gitignore'));
      await chmod(path.join(project.cwd, 'content/b.mp3'), 0);
      const run = await project.asset(['push', '--json']);
      assert.equal(run.code, 1);
      assert.deepEqual(run.json.written, ['content/a.mp3.ptr', 'content/c.mp3.ptr']);
      assert.match(run.json.problems[0], /^b\.mp3: EACCES/);
      assert.match(run.json.problems[1], /^deep\/d\.mp3: .*\.gitignore is not a regular file/);
      assert.equal(run.json.problems.length, 2);
    });
  });
});

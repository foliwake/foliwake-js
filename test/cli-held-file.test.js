// One file under upload (files/held-file.ts of @foliwake/cli) is bound to the state it had when it was first looked at:
// an edit behind the reader, another file at its path, a pipe there, and an edit that puts the time back all end the
// work before one of the new bytes is handed out. Then the commands that use it, whose files are replaced between two
// parts; `asset send` and `asset import` have the same test in their own files.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { appendFile, mkdtemp, open, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { ensureBlobs } from '../packages/cli/dist/files/ensure-blobs.js';
import { HeldFile, lookAt } from '../packages/cli/dist/files/held-file.js';
import { cacheableFile } from '../packages/cli/dist/files/local/hash-trust.js';
import { assetHome } from './helpers/asset-project.js';
import { PART_BYTES, SITE, TOKEN, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const OLD = Buffer.alloc(16 * PART_BYTES, 1);
const NEW = Buffer.alloc(OLD.length, 2);
const CHANGED = /changed since it was read, so it was not used/;

function putPipe(file) {
  rmSync(file);
  execFileSync('mkfifo', [file]);
}

/** Another file of the same size at the path, as an editor that saves by a rename leaves it. */
function replace(file, bytes = NEW) {
  writeFileSync(`${file}.new`, bytes);
  renameSync(`${file}.new`, file);
}

describe('a held file', { timeout: 30_000 }, () => {
  let root;
  let file;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-held-'));
    file = path.join(root, 'a.bin');
    await writeFile(file, OLD);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  /** Everything that reads it, or says that it still has its bytes. */
  const USES = {
    read: (held) => held.read(PART_BYTES, 10),
    digest: (held) => held.digest(),
    confirm: (held) => held.confirm(sha256Of(OLD)),
  };
  async function assertRefused(held) {
    for (const [name, use] of Object.entries(USES)) await assert.rejects(use(held), CHANGED, name);
  }

  test('unchanged: its bytes, size and SHA-256', async () => {
    const held = await HeldFile.at(file);
    assert.deepEqual(await held.digest(), { sha256: sha256Of(OLD), size: OLD.length });
    assert.deepEqual(await held.read(5, 7), OLD.subarray(5, 12));
    await held.confirm(sha256Of(OLD));
    assert.equal(JSON.stringify({ held }), JSON.stringify({ held: file }));
  });

  const CHANGES = {
    'more bytes': () => appendFile(file, 'x'),
    'fewer bytes': () => writeFile(file, OLD.subarray(1)),
    'another file at its path': () => replace(file),
    'the same bytes in another file': () => replace(file, OLD),
    'a pipe in its place': () => putPipe(file),
    'a link in its place': async () => {
      renameSync(file, `${file}.old`);
      await symlink(`${file}.old`, file);
    },
    'nothing in its place': () => rm(file),
    'an edit of the same size with its mtime put back': async () => {
      const { atime, mtime } = await stat(file);
      await sleep(20); // some file systems move the ctime in steps of a few milliseconds
      const handle = await open(file, 'r+');
      await handle.write(Buffer.from([9]), 0, 1, 0);
      await handle.close();
      await utimes(file, atime, mtime);
      assert.equal((await stat(file)).mtimeMs, mtime.getTime());
    },
  };
  for (const [name, change] of Object.entries(CHANGES)) {
    test(`${name}: nothing is read any more`, async () => {
      if (name.includes('mtime')) await utimes(file, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
      const held = await HeldFile.at(file);
      await change();
      await assertRefused(held);
    });
  }

  test('an edit behind the reader, while it reads', async (context) => {
    const handle = await open(file, 'r');
    const { read } = Object.getPrototypeOf(handle);
    let reads = 0;
    context.mock.method(Object.getPrototypeOf(handle), 'read', async function counted(...args) {
      const result = await read.apply(this, args);
      reads += 1;
      if (reads === 3) {
        const writer = openSync(file, 'r+');
        writeSync(writer, Buffer.from([9]), 0, 1, 0);
        closeSync(writer);
      }
      return result;
    });
    await handle.close();
    await sleep(20);
    const held = await HeldFile.at(file);
    await assert.rejects(held.digest(), CHANGED);
    assert.ok(reads >= 4, 'it was under way');
  });

  for (const [name, put] of Object.entries({ 'a pipe': putPipe, 'another file': replace })) {
    test(`${name} that takes its place between the look and the open`, async () => {
      let isArmed = false;
      const look = async () => {
        const found = await lookAt(file);
        if (isArmed) put(file);
        isArmed = false;
        return found;
      };
      const way = { place: file, look, refusal: (why) => new Error(why) };
      const held = await HeldFile.take(way);
      isArmed = true;
      await assert.rejects(held.read(0, 10), /^Error: changed$/);
    });
  }

  test('what is no regular file is not taken', async () => {
    const link = path.join(root, 'link');
    await symlink(file, link);
    putPipe(file);
    for (const place of [file, link, root, path.join(root, 'none')]) {
      await assert.rejects(HeldFile.at(place), /is not a regular file/);
    }
  });

  test('the bytes are read again only where the state cannot be trusted', async (context) => {
    const other = sha256Of(NEW);
    await assert.rejects((await HeldFile.at(file)).confirm(other), CHANGED, 'touched right before');
    if (!(await cacheableFile(file, await stat(file, { bigint: true })))) return context.skip('coarse timestamps');
    await sleep(2_200);
    await (await HeldFile.at(file)).confirm(other); // the state alone says that nothing changed
  });
});

describe('an edit that leaves no trace in the state of the file', { timeout: 30_000 }, () => {
  const PIECE = 256 * 1024;
  const bytes = Buffer.alloc(3 * PIECE + 500, 1);
  let root;
  let file;
  let held;
  beforeEach(async (context) => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-held-'));
    file = path.join(root, 'a.bin');
    await writeFile(file, bytes);
    // As a file system with coarse timestamps tells it: the state stays the one of the first look.
    const state = await stat(file, { bigint: true });
    const handle = await open(file);
    context.mock.method(Object.getPrototypeOf(handle), 'stat', async () => state);
    await handle.close();
    const refusal = (why) => new Error(why);
    held = await HeldFile.take({ place: file, look: () => state, refusal });
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  function edit(at) {
    const handle = openSync(file, 'r+');
    writeSync(handle, Buffer.from([2]), 0, 1, at);
    closeSync(handle);
  }

  test('a read that has the edited bytes, or bytes beside them, is refused', async () => {
    assert.equal((await held.digest()).sha256, sha256Of(bytes));
    edit(2 * PIECE + 10);
    assert.deepEqual(await held.read(0, 2 * PIECE), bytes.subarray(0, 2 * PIECE), 'the pieces before it');
    assert.deepEqual(await held.read(3 * PIECE, 500), bytes.subarray(3 * PIECE), 'the last, shorter one');
    for (const [offset, length] of [
      [2 * PIECE, PIECE],
      [PIECE + 7, PIECE],
      [2 * PIECE + 10, 1],
    ]) {
      await assert.rejects(held.read(offset, length), /^Error: changed$/, `${length} from ${offset}`);
    }
  });

  test('any range of an unchanged file is as it was hashed', async () => {
    await held.digest();
    for (const [offset, length] of [
      [0, 1],
      [PIECE - 1, 2],
      [5, 2 * PIECE],
      [3 * PIECE + 499, 1],
      [0, bytes.length],
    ]) {
      assert.deepEqual(await held.read(offset, length), bytes.subarray(offset, offset + length));
    }
  });

  test('it is found when the bytes are confirmed', async () => {
    await held.digest();
    edit(10);
    await assert.rejects(held.confirm(sha256Of(bytes)), /^Error: changed$/);
    await assert.rejects(held.read(0, 1), /^Error: changed$/, 'the bytes hashed first count, not the edited ones');
  });
});

describe('a file that is replaced between two parts', { timeout: 120_000 }, () => {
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

  const COMMANDS = {
    'add --as': ['add', 'content/a.mp3', '--as', 'a'],
    'add, with a pointer': ['add', 'content/a.mp3'],
    push: ['push', '--assets-over', '9'],
  };
  for (const [name, args] of Object.entries(COMMANDS)) {
    for (const [what, put] of Object.entries({ 'another file': replace, 'a pipe': putPipe })) {
      test(`${name}, ${what}: none of its bytes leave, and nothing is named`, async () => {
        const project = await home.folder({ 'content/a.mp3': OLD });
        api.state.intercept = (request) => {
          if (/\/parts\/1$/.test(request)) put(path.join(project.cwd, 'content/a.mp3'));
        };
        const run = await project.asset(args);
        assert.equal(run.code, 1, run.stderr);
        assert.match(run.stderr, CHANGED);
        assert.deepEqual(api.state.requests.filter((request) => request.startsWith('PUT')).length, 1);
        const [{ parts }] = [...api.state.sessions.values()];
        assert.deepEqual(parts, [OLD.subarray(0, PART_BYTES)]);
        assert.equal(await project.has('content/a.mp3.ptr'), false);
        assert.equal(api.state.catalog.items.length, 0);
      });
    }
  }

  test('of two copies of one file the other one changes: it is not stored as it is now', async () => {
    const project = await home.folder({ 'content/a.mp3': OLD, 'content/b.mp3': OLD });
    const places = ['a', 'b'].map((name) => path.join(project.cwd, `content/${name}.mp3`));
    const blobs = await Promise.all(
      places.map(async (place) => {
        const id = { sha256: sha256Of(OLD), bytes: OLD.length, ext: 'mp3' };
        return { path: path.basename(place), ...id, local: await HeldFile.at(place), pointed: false };
      }),
    );
    api.state.intercept = (request) => {
      if (/\/complete$/.test(request)) replace(places[1]);
    };
    const { outcomes } = await ensureBlobs({ origin: api.origin, site: SITE, token: TOKEN }, blobs);
    assert.deepEqual(
      outcomes.map(({ blob, state }) => [blob.path, state]),
      [
        ['a.mp3', 'uploaded'],
        ['b.mp3', 'failed'],
      ],
    );
    assert.match(outcomes[1].message, CHANGED);
  });

  test('a stored file that changes after it was hashed: a push does not name it', async () => {
    const project = await home.folder({ 'content/a.mp3': OLD });
    api.state.stored.set(`${sha256Of(OLD)}.mp3`, OLD);
    api.state.intercept = (request) => {
      if (request === 'POST /batch') replace(path.join(project.cwd, 'content/a.mp3'));
    };
    const run = await project.asset(['push', '--assets-over', '9', '--json']);
    assert.equal(run.code, 1);
    assert.deepEqual([run.json.outcomes[0].state, run.json.written], ['failed', []]);
    assert.match(run.json.outcomes[0].message, CHANGED);
  });
});

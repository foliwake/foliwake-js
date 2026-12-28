// The temporary files of `foliwake asset`: each writer makes its own in a folder of its own, so a file that another
// process has at a name that could be foreseen is never written over and never removed, whether the write succeeds or
// fails. The writers are the engine's (files/local/) and the one of `asset fetch --beside`.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { constants } from 'node:fs';
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { fetchAssets } from '../packages/cli/dist/files/asset-fetch.js';
import { cleanupCount } from '../packages/cli/dist/files/interrupt.js';
import { copyIntoCache, installCopy, receiveIntoCache } from '../packages/cli/dist/files/install-new.js';
import { openBlobCache } from '../packages/cli/dist/files/local/blob-cache.js';
import { cloneOrCopy } from '../packages/cli/dist/files/clone-file.js';
import { writeIndex } from '../packages/cli/dist/files/local/hash-index.js';
import { writePointerFile } from '../packages/cli/dist/files/local/pointer-files.js';
import { pointerBytes } from '../packages/cli/dist/files/pointer.js';
import { SITE, TOKEN, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const FOREIGN = 'made by another process';
const NOW = 1_800_000_000_000;
const BYTES = Buffer.from('the bytes of a file');
const SHA256 = sha256Of(BYTES);
const POINTER = { sha256: SHA256, bytes: BYTES.length, type: 'audio/mpeg' };

describe('temporary files', () => {
  let root;
  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-temporaries-'));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  /** A foreign file at `name`; the returned check says that it is as it was and that nothing else was left. */
  async function foreign(name) {
    await mkdir(path.dirname(name), { recursive: true });
    await writeFile(name, FOREIGN);
    return async (expected) => {
      assert.equal(await readFile(name, 'utf8'), FOREIGN);
      assert.deepEqual((await readdir(path.dirname(name))).sort(), [path.basename(name), ...expected].sort());
    };
  }

  test('the file cache', async (context) => {
    context.mock.method(Date, 'now', () => NOW);
    const cache = openBlobCache(root);
    const target = cache.pathOf(SHA256);
    const requireIntact = await foreign(`${target}.${process.pid}.${NOW}.tmp`);
    await assert.rejects(cache.put(SHA256, BYTES.length, Readable.from([Buffer.from('damage')])), /nothing was kept/);
    await requireIntact([]);
    await cache.put(SHA256, BYTES.length, Readable.from([BYTES]));
    await requireIntact([SHA256]);
  });

  test('the pointer file', async (context) => {
    context.mock.method(Date, 'now', () => NOW);
    const requireIntact = await foreign(path.join(root, `.a.mp3.ptr.${process.pid}.${NOW}.tmp`));
    await mkdir(path.join(root, 'a.mp3.ptr')); // a pointer cannot be renamed over a folder
    await assert.rejects(writePointerFile(path.join(root, 'a.mp3'), POINTER));
    await requireIntact(['a.mp3.ptr']);
    await rm(path.join(root, 'a.mp3.ptr'), { recursive: true });
    await writePointerFile(path.join(root, 'a.mp3'), POINTER);
    await requireIntact(['a.mp3.ptr']);
  });

  test('the hash index', async (context) => {
    context.mock.method(Date, 'now', () => NOW);
    const index = path.join(root, 'v2.json');
    const requireIntact = await foreign(`${index}.${process.pid}.${NOW}.tmp`);
    await mkdir(index);
    await assert.rejects(writeIndex(index, Buffer.from('key'), new Map()));
    await requireIntact(['v2.json']);
    await rm(index, { recursive: true });
    await writeIndex(index, Buffer.from('key'), new Map());
    await requireIntact(['v2.json']);
  });

  /** Runs `work`; how many cleanups were registered each time something in `folder` was about to be removed. */
  async function cleanupsAtRemoval(context, folder, work) {
    const counts = [];
    const remove = fs.rm;
    const mocked = context.mock.method(fs, 'rm', (target, options) => {
      if (path.dirname(target) === folder) counts.push(cleanupCount());
      return remove(target, options);
    });
    syncBuiltinESMExports();
    try {
      await work();
    } finally {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }
    return counts;
  }

  test('Ctrl-C removes what is being written into the cache, until it is gone', async (context) => {
    const cache = openBlobCache(path.join(root, 'cache'));
    const source = path.join(root, 'a.mp3');
    await writeFile(source, BYTES);
    const writers = [
      () => receiveIntoCache(cache, POINTER, Readable.from([BYTES])),
      () => copyIntoCache(cache, POINTER, source),
    ];
    for (const write of writers) {
      assert.deepEqual(await cleanupsAtRemoval(context, path.dirname(cache.pathOf(SHA256)), write), [1]);
      assert.equal(cleanupCount(), 0);
    }
  });

  describe('a second file with the same bytes', () => {
    const CLONING = constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL;
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    let source;
    beforeEach(async () => {
      source = path.join(root, 'a.mp3');
      await writeFile(source, BYTES);
    });
    afterEach(() => Object.defineProperty(process, 'platform', platform));

    /** Clones on a computer with this platform; `cp`: whether its command works. What was tried, in order. */
    async function cloneOn(context, name, cp) {
      const tried = [];
      const target = path.join(root, `on-${name}-${cp}`);
      const copyFile = fs.copyFile;
      const runs = context.mock.method(childProcess, 'execFile', (command, args, done) => {
        tried.push([command, ...args]);
        fs.writeFile(target, cp ? BYTES : 'half').then(() => done(cp ? null : new Error('cp: no clones here')));
      });
      const copies = context.mock.method(fs, 'copyFile', (from, to, mode) => {
        tried.push(mode);
        return copyFile(from, to, mode);
      });
      Object.defineProperty(process, 'platform', { ...platform, value: name });
      syncBuiltinESMExports();
      try {
        await cloneOrCopy(source, target);
      } finally {
        for (const { mock } of [runs, copies]) mock.restore();
        syncBuiltinESMExports();
      }
      assert.deepEqual(await readFile(target), BYTES);
      return tried;
    }

    test('is a clone where the file system can, else a copy', async (context) => {
      const cp = (name) => ['/bin/cp', '-c', source, path.join(root, name)];
      assert.deepEqual(await cloneOn(context, 'linux', true), [CLONING]);
      assert.deepEqual(await cloneOn(context, 'darwin', true), [cp('on-darwin-true')]);
      assert.deepEqual(await cloneOn(context, 'darwin', false), [cp('on-darwin-false'), CLONING]);
    });

    test('is never the same file: an edit of one leaves the others as they are', async () => {
      const cache = openBlobCache(path.join(root, 'cache'));
      const target = path.join(root, 'b.mp3');
      await copyIntoCache(cache, POINTER, source);
      await installCopy(target, cache.pathOf(SHA256), POINTER);
      for (const file of [source, target]) await writeFile(file, 'edited');
      assert.deepEqual(await readFile(cache.pathOf(SHA256)), BYTES);
      await assert.rejects(copyIntoCache(cache, POINTER, source), /nothing was kept/);
      assert.equal(await installCopy(path.join(root, 'c.mp3'), source, POINTER), false);
      assert.deepEqual((await readdir(root)).sort(), ['a.mp3', 'b.mp3', 'cache']);
    });
  });

  test('a file that fetch puts beside its pointer', async (context) => {
    const api = await startFilesApi();
    process.env.FOLIWAKE_CACHE_DIR = path.join(root, 'cache');
    try {
      api.state.stored.set(`${SHA256}.mp3`, BYTES);
      const content = path.join(root, 'content');
      const requireIntact = await foreign(path.join(content, `.a.mp3.${process.pid}.tmp`));
      await writeFile(path.join(content, 'a.mp3.ptr'), pointerBytes(POINTER));
      const client = { origin: api.origin, site: SITE, token: TOKEN };
      const counts = await cleanupsAtRemoval(context, content, async () => {
        const { fetched } = await fetchAssets(client, content, { beside: true });
        assert.deepEqual(fetched, [{ path: 'a.mp3', downloaded: true, beside: true }]);
      });
      assert.deepEqual(counts, [1], 'Ctrl-C still removes the temporary folder while fetch does');
      await requireIntact(['a.mp3', 'a.mp3.ptr']);
      assert.equal(cleanupCount(), 0);
      const listeners = () => ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal));
      const installed = listeners();
      for (let again = 0; again < 3; again += 1) {
        await rm(path.join(content, 'a.mp3'));
        await fetchAssets(client, content, { beside: true });
      }
      assert.deepEqual([listeners(), cleanupCount()], [installed, 0]);
    } finally {
      delete process.env.FOLIWAKE_CACHE_DIR;
      await api.close();
    }
  });
});

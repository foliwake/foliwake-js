// The temporary files of `foliwake asset`: each writer makes its own in a folder of its own, so a file that another
// process has at a name that could be foreseen is never written over and never removed, whether the write succeeds or
// fails. The writers are the engine's (files/local/) and the one of `asset fetch --beside`.
import assert from 'node:assert/strict';
import fs, { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { fetchAssets } from '../packages/cli/dist/files/asset-fetch.js';
import { cleanupCount } from '../packages/cli/dist/files/interrupt.js';
import { openBlobCache } from '../packages/cli/dist/files/local/blob-cache.js';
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

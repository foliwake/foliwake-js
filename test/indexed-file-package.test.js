// @foliwake/indexed-file: the writer gives the engine's bytes (the golden vectors), and `buildIndexedFile` puts a
// checked file on disk or leaves the disk as it was.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, chownSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as api from '@foliwake/indexed-file';
import * as format from '@foliwake/indexed-file/format';

import { sha256 } from '../tools/indexed-file-sync.mjs';
import { VECTORS } from './fixtures/indexed-file/inputs/inputs.mjs';
import { buildVector, vectorRecords } from './fixtures/indexed-file/inputs/records.mjs';

const VECTOR_FILES = fileURLToPath(new URL('./fixtures/indexed-file/vectors/', import.meta.url));
const T = { timeout: 120_000 };
const MANY_RECORDS = 400_000;
const SMALL_HEAP_MB = 32;
const MIB = 1 << 20;
const META = { key: [{ name: 'id', type: 'string' }], payload: 'bytes', tag: 'test/1' };
const keyOf = (id) => api.encodeKey(META.key, [id]);
const record = (id, size = 10) => ({ key: keyOf(id), payload: new Uint8Array(size).fill(id.length) });

let folder;
let out;
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'foliwake-indexed-file-'));
  out = path.join(folder, 'data.fwix');
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

for (const vector of VECTORS) {
  test(`${vector.name}: the bytes of the engine, in memory and on disk`, T, async () => {
    const stored = readFileSync(path.join(VECTOR_FILES, `${vector.name}.fwix`));
    assert.equal(sha256(await buildVector(vector, format)), sha256(stored));
    const { meta, blockSize } = vector;
    const built = await api.buildIndexedFile(out, { meta, blockSize, records: vectorRecords(vector, format) });
    assert.equal(built.sha256, sha256(stored));
    assert.equal(built.bytes, stored.length);
    assert.deepEqual(readFileSync(out), stored);
    assert.deepEqual(readdirSync(folder), ['data.fwix']);
  });
}

test('what a script can import is a decision', () => {
  assert.deepEqual(Object.keys(api).sort(), [
    'IndexedFileError',
    'IndexedFileWriter',
    'WRITER_PROFILE',
    'buildIndexedFile',
    'compareBytes',
    'encodeGroup',
    'encodeKey',
    'encodeRow',
    'geoCell',
    'openFileSource',
    'openIndexedFile',
    'rowKey',
    'verifyIndexedFile',
  ]);
});

test('a generator of records goes in, and each is found again', T, async () => {
  const ids = Array.from({ length: 5000 }, (_, i) => String(i).padStart(6, '0'));
  async function* records() {
    for (const id of ids) yield record(id, 300);
  }
  const built = await api.buildIndexedFile(out, { meta: META, blockSize: 4096, records: records() });
  assert.equal(built.records, 5000);
  const source = await api.openFileSource(out);
  const file = await api.openIndexedFile(source, { accept: ['test/1'] });
  assert.equal((await file.get(keyOf('004321'))).payload.length, 300);
  assert.equal(await file.get(keyOf('nothing')), null);
  await source.close();
});

describe('a build that fails leaves the file that was there, and nothing else', T, () => {
  async function assertRefused(records, refusal) {
    writeFileSync(out, 'before');
    await assert.rejects(api.buildIndexedFile(out, { meta: META, records }), refusal);
    assert.equal(readFileSync(out, 'utf8'), 'before');
    assert.deepEqual(readdirSync(folder), ['data.fwix']);
  }

  test('a key twice, keys out of order', async () => {
    await assertRefused([record('a'), record('a')], /two records have the same key/);
    await assertRefused([record('b'), record('a')], /records are not in key order/);
  });

  test('a source of records that fails', async () => {
    async function* records() {
      yield record('a');
      throw new Error('the database went away');
    }
    await assertRefused(records(), /the database went away/);
  });

});

describe('an abort by the caller leaves the file that was there, and nothing else', T, () => {
  const REASON = new Error('stopped by the caller');
  let stop;
  beforeEach(() => {
    stop = new AbortController();
    writeFileSync(out, 'before');
  });

  async function assertStopped(records) {
    const building = api.buildIndexedFile(out, { meta: META, records, signal: stop.signal });
    await assert.rejects(building, (error) => error === REASON);
    assert.deepEqual(readdirSync(folder), ['data.fwix']);
    assert.equal(readFileSync(out, 'utf8'), 'before');
  }

  test('before the build: the records are not touched', async () => {
    stop.abort(REASON);
    let isTouched = false;
    const records = {
      [Symbol.iterator]: () => {
        isTouched = true;
        return [].values();
      },
    };
    await assertStopped(records);
    assert.equal(isTouched, false);
  });

  test('between two records', async () => {
    async function* records() {
      yield record('a');
      stop.abort(REASON);
      yield record('b');
    }
    await assertStopped(records());
  });

  test('while the source waits for a record that never comes', async () => {
    let isReturned = false;
    const records = {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          setImmediate(() => stop.abort(REASON));
          return new Promise(() => {});
        },
        return: () => {
          isReturned = true;
          return new Promise(() => {});
        },
      }),
    };
    await assertStopped(records);
    assert.equal(isReturned, true);
  });

  test('while the source is opened', async () => {
    const records = {
      [Symbol.asyncIterator]: () => {
        stop.abort(REASON);
        return { next: () => new Promise(() => {}) };
      },
    };
    await assertStopped(records);
  });

  test('while the data are copied: the piece in hand is the last one', async (t) => {
    const { open } = fs;
    const written = [];
    t.mock.method(fs, 'open', async (file, ...rest) => {
      const handle = await open(file, ...rest);
      if (!file.endsWith('file.fwix')) return handle;
      const { writeFile } = handle;
      t.mock.method(handle, 'writeFile', async (bytes) => {
        written.push(bytes.length);
        if (written.length === 2) stop.abort(REASON); // the head of the file, then the first piece of the data
        return writeFile.call(handle, bytes);
      });
      return handle;
    });
    // Random bytes do not get smaller: five pieces of 1 MiB.
    const records = Array.from({ length: 10 }, (_, i) => ({ key: keyOf(`k${i}`), payload: randomBytes(MIB / 2) }));
    await assertStopped(records);
    assert.equal(written.length, 2);
    assert.equal(written[1], MIB);
  });

  test('a signal costs no memory per record: many records in a small heap', async () => {
    const script = `
      import { buildIndexedFile, encodeKey } from ${JSON.stringify(import.meta.resolve('@foliwake/indexed-file'))};
      const meta = { key: [{ name: 'id', type: 'u32' }], payload: 'bytes', tag: 'test/1' };
      const payload = new Uint8Array(1);
      function* records() {
        for (let id = 0; id < ${MANY_RECORDS}; id += 1) yield { key: encodeKey(meta.key, [id]), payload };
      }
      const { signal } = new AbortController();
      const built = await buildIndexedFile(${JSON.stringify(out)}, { meta, records: records(), signal });
      console.log(built.records);`;
    const args = [`--max-old-space-size=${SMALL_HEAP_MB}`, '--input-type=module', '-e', script];
    const child = spawn(process.execPath, args, { timeout: 110_000, stdio: ['ignore', 'pipe', 'ignore'] });
    let said = '';
    child.stdout.on('data', (text) => (said += text));
    const [code] = await once(child, 'close');
    assert.deepEqual([code, said], [0, `${MANY_RECORDS}\n`]);
  });

  test('while the file is checked: its permissions are not even looked at', async (t) => {
    const { open } = fs;
    t.mock.method(fs, 'open', async (file, flags) => {
      if (flags === 'r') stop.abort(REASON);
      return open(file, flags);
    });
    const lstat = t.mock.method(fs, 'lstat');
    await assertStopped([record('a')]);
    assert.equal(lstat.mock.callCount(), 0);
  });

  test('in the last step before the file gets its name', async (t) => {
    const { lstat } = fs;
    t.mock.method(fs, 'lstat', async (file) => {
      stop.abort(REASON);
      return lstat(file);
    });
    await assertStopped([record('a')]);
  });

  test('a refused record lets the source close before the build ends', async () => {
    const steps = [];
    async function* records() {
      try {
        yield record('b');
        yield record('a');
      } finally {
        await new Promise((go) => setTimeout(go, 20));
        steps.push('closed');
      }
    }
    const building = api.buildIndexedFile(out, { meta: META, records: records(), signal: stop.signal });
    await assert.rejects(building, /not in key order/);
    assert.deepEqual(steps, ['closed']);
  });
});

const WITH_SIGNALS = { ...T, skip: process.platform === 'win32' };

test('a build leaves the signals to the program, also one that it handles once', WITH_SIGNALS, async () => {
  const script = `
    import { buildIndexedFile } from ${JSON.stringify(import.meta.resolve('@foliwake/indexed-file'))};
    const stop = new AbortController();
    const alive = setInterval(() => {}, 1000);
    process.once('SIGINT', () => stop.abort(new Error('the program decides')));
    async function* records() {
      console.log('started', process.listenerCount('SIGINT'), process.listenerCount('SIGTERM'));
      await new Promise((go) => stop.signal.addEventListener('abort', go));
      yield { key: Uint8Array.of(97), payload: Uint8Array.of(1) };
    }
    const options = { meta: ${JSON.stringify(META)}, records: records(), signal: stop.signal };
    await buildIndexedFile(${JSON.stringify(out)}, options).catch((error) => console.log(error.message));
    clearInterval(alive);
    console.log('the program goes on');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { timeout: 30_000 });
  let said = '';
  child.stdout.on('data', (text) => {
    if (said === '') child.kill('SIGINT');
    said += text;
  });
  const [code, signal] = await once(child, 'close');
  assert.deepEqual([code, signal], [0, null]);
  assert.equal(said, 'started 1 0\nthe program decides\nthe program goes on\n');
  assert.deepEqual(readdirSync(folder), []);
});

describe('a staging folder that cannot be removed', { ...T, skip: process.platform === 'win32' }, () => {
  test('the file is there: the build succeeded and names what is left', async (t) => {
    t.mock.method(fs, 'rm', async () => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    const built = await api.buildIndexedFile(out, { meta: META, records: [record('a')] });
    assert.equal(built.records, 1);
    assert.equal(built.scratchLeft.length, 1);
    assert.ok(readdirSync(folder).includes('data.fwix'));
    assert.ok(readdirSync(folder).includes(path.basename(built.scratchLeft[0])));
  });

  test('the build failed: its own error, with what is left', async (t) => {
    t.mock.method(fs, 'rm', async () => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    const building = api.buildIndexedFile(out, { meta: META, records: [record('b'), record('a')] });
    await assert.rejects(building, /records are not in key order \(could not remove: .*\.staging-/);
  });
});

test('a staging folder that stays never hides the first error, also one that cannot change', T, async (t) => {
  t.mock.method(fs, 'rm', async () => {
    throw new Error('busy');
  });
  for (const reason of [Object.freeze(new Error('the database went away')), 'a text, no error']) {
    async function* records() {
      yield record('a');
      throw reason;
    }
    const building = api.buildIndexedFile(out, { meta: META, records: records() });
    await assert.rejects(building, (error) => error === reason);
  }
});

describe('who may read the file', { ...T, skip: process.platform === 'win32' }, () => {
  const modeOf = () => statSync(out).mode & 0o777;
  const build = () => api.buildIndexedFile(out, { meta: META, records: [record('a')] });

  for (const [umask, mode] of [
    [0o022, 0o644],
    [0o077, 0o600],
  ]) {
    test(`a new file: the umask ${umask.toString(8)} of the program`, async () => {
      const before = process.umask(umask);
      try {
        await build();
      } finally {
        process.umask(before);
      }
      assert.equal(modeOf(), mode);
    });
  }

  test('when the permissions of the file that is there cannot be read, the build fails and it stays', async (t) => {
    writeFileSync(out, 'private');
    chmodSync(out, 0o600);
    const failure = Object.assign(new Error('a disk error'), { code: 'EIO' });
    t.mock.method(fs, 'lstat', async () => {
      throw failure;
    });
    await assert.rejects(build(), (error) => error === failure);
    assert.equal(readFileSync(out, 'utf8'), 'private');
    assert.equal(modeOf(), 0o600);
  });

  for (const [who, change] of [
    ['the owner', { uid: 54_321 }],
    ['the group', { gid: 54_321 }],
  ]) {
    for (const code of ['EPERM', 'EIO']) {
      test(`${who} of a replaced file cannot be given (${code}): the build fails and the file stays`, async (t) => {
        const { lstat } = fs;
        t.mock.method(fs, 'lstat', async (file) => Object.assign(await lstat(file), change));
        t.mock.method(fs, 'chown', async () => {
          throw Object.assign(new Error('refused'), { code });
        });
        writeFileSync(out, 'before');
        chmodSync(out, 0o604);
        await assert.rejects(build(), /write to another name, or remove the old file first\.$/);
        assert.equal(readFileSync(out, 'utf8'), 'before');
        assert.equal(modeOf(), 0o604);
        assert.deepEqual(readdirSync(folder), ['data.fwix']);
      });
    }
  }

  test('the group of a file that is replaced', async (t) => {
    writeFileSync(out, 'before');
    const other = process.getgroups().find((gid) => gid !== statSync(out).gid);
    if (other === undefined) return t.skip('this user is in one group only');
    chownSync(out, process.getuid(), other);
    chmodSync(out, 0o640);
    await build();
    assert.equal(statSync(out).gid, other);
    assert.equal(modeOf(), 0o640);
  });

  test('a file that is replaced keeps its permissions', async () => {
    for (const mode of [0o600, 0o664]) {
      writeFileSync(out, 'before');
      chmodSync(out, mode);
      await build();
      assert.equal(modeOf(), mode);
    }
  });
});

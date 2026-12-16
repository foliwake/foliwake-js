// @foliwake/indexed-file: the writer gives the engine's bytes (the golden vectors), and `buildIndexedFile` puts a
// checked file on disk or leaves the disk as it was.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const T = { timeout: 60_000 };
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
  assert.equal(statSync(out).mode & 0o777, 0o644);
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

  test('Ctrl-C', { skip: process.platform === 'win32' }, async () => {
    writeFileSync(out, 'before');
    const script = `
      import { buildIndexedFile } from ${JSON.stringify(import.meta.resolve('@foliwake/indexed-file'))};
      async function* records() { console.log('started'); await new Promise((go) => setTimeout(go, 30_000)); }
      await buildIndexedFile(${JSON.stringify(out)}, { meta: ${JSON.stringify(META)}, records: records() });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { timeout: 30_000 });
    await once(child.stdout, 'data');
    assert.equal(readdirSync(folder).length, 2, 'the staging folder is there while it builds');
    child.kill('SIGINT');
    const [, signal] = await once(child, 'exit');
    assert.equal(signal, 'SIGINT');
    assert.deepEqual(readdirSync(folder), ['data.fwix']);
    assert.equal(readFileSync(out, 'utf8'), 'before');
  });
});

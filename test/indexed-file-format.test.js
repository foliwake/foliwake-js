// The copy of the engine's indexed file format in @foliwake/client: unchanged since its sync, and the reader gives
// back every record of the format's golden vectors.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { openIndexedFile } from '@foliwake/client/indexed-file';

import { canonicalJson } from '../packages/client/dist/indexed-file/format/canonical-json.js';
import { FORMAT_DIR, original, readRecord, REWRITES, sha256, VECTORS_DIR } from '../tools/indexed-file-sync.mjs';
import { withServer } from './helpers/range-server.js';

const TIMEOUT = { timeout: 30_000 };
const record = readRecord();
const list = JSON.parse(readFileSync(path.join(VECTORS_DIR, 'vectors.json'), 'utf8'));

test('format/ holds exactly the engine modules of the last sync, changed only by the listed rewrites', () => {
  const files = readdirSync(FORMAT_DIR).sort();
  assert.deepEqual(files, Object.keys(record.modules));
  for (const file of files) {
    const text = readFileSync(path.join(FORMAT_DIR, file), 'utf8');
    assert.equal(sha256(original(file, text)), record.modules[file], `${file} was edited by hand`);
  }
  for (const { file } of REWRITES) assert.ok(files.includes(file), `${file} is copied`);
});

test('the vector files are the ones their list names', () => {
  assert.equal(sha256(readFileSync(path.join(VECTORS_DIR, 'vectors.json'))), record.vectors);
  assert.ok(list.vectors.length >= 10, 'the list is not empty');
  for (const { file, sha256: expected } of list.vectors) {
    assert.equal(sha256(readFileSync(path.join(VECTORS_DIR, file))), expected, file);
  }
});

function u32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

/** The digest of `vectors.json`: key and payload of every record. Row payloads are canonical JSON of the value. */
function digestOf(entries) {
  const hash = createHash('sha256');
  for (const { encodedKey: key, value } of entries) {
    const payload = value instanceof Uint8Array ? value : Buffer.from(canonicalJson(value, 18));
    hash.update(u32(key.length)).update(key).update(u32(payload.length)).update(payload);
  }
  return hash.digest('hex');
}

async function readAll(url, options) {
  const file = await openIndexedFile(url, options);
  const entries = [];
  for await (const entry of file.scanEach()) entries.push(entry);
  return { file, entries };
}

for (const vector of list.vectors) {
  test(`golden vector ${vector.name}: every record, by ranges and whole`, TIMEOUT, async () => {
    const bytes = readFileSync(path.join(VECTORS_DIR, vector.file));
    await withServer(bytes, async (server) => {
      server.servesWhole = true;
      for (const options of [{}, { whole: true }]) {
        const { file, entries } = await readAll(server.url, options);
        assert.equal(entries.length, vector.records);
        assert.equal(digestOf(entries), vector.recordsDigest);
        assert.equal(file.meta.records, vector.records);
        assert.equal(file.meta.bytes, vector.bytes);
      }
    });
  });
}

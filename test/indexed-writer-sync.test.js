// The writer of indexed files and the `index` commands are the engine's own code (tools/indexed-writer-sync.mjs).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readRecord as readerRecord, sha256 } from '../tools/indexed-file-sync.mjs';
import {
  CHANGES,
  changed,
  compressorHere,
  compressorProblem,
  copiesHere,
  differences,
  readRecord,
  uselessChanges,
} from '../tools/indexed-writer-sync.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORMAT = 'packages/indexed-file/src/format';

test('the copies are those of the recorded engine commit, never edited by hand', () => {
  const record = readRecord();
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.equal(record.license, 'Apache-2.0');
  assert.deepEqual(copiesHere().sort(), Object.keys(record.files).sort());
  for (const [file, { here }] of Object.entries(record.files)) {
    assert.equal(sha256(readFileSync(path.join(ROOT, file))), here, file);
  }
});

test('the browser reader in @foliwake/client has the same version of every module it shares with the writer', () => {
  const { files } = readRecord();
  const { modules } = readerRecord();
  assert.ok(Object.keys(modules).length > 10);
  for (const [name, engine] of Object.entries(modules)) {
    assert.equal(files[`${FORMAT}/${name}`]?.engine, engine, `${name}: sync both from one commit of the engine`);
  }
});

test('both builders of files treat the permissions of a replaced file with the same code', () => {
  const [library, command] = ['packages/indexed-file/src', 'packages/cli/src/tabular'];
  const textIn = (folder) => readFileSync(path.join(ROOT, folder, 'permissions.ts'), 'utf8');
  assert.equal(textIn(library), textIn(command));
});

test('the check before a release names what the engine has changed, added and removed', () => {
  const name = 'crc32.ts';
  const text = readFileSync(path.join(ROOT, FORMAT, name), 'utf8');
  const here = [`${FORMAT}/${name}`];
  const engine = (file) => ({ files: [{ to: FORMAT, name, text, ...file }] });
  assert.deepEqual(differences(engine({}), here), []);
  assert.deepEqual(differences(engine({ text: `${text}// changed` }), here), here);
  assert.deepEqual(differences(engine({ name: 'new.ts' }), here), [`${FORMAT}/new.ts`, ...here]);
});

test('another version of the compressor in the engine is a difference too: it changes the bytes', () => {
  assert.deepEqual(readRecord().compressor, { fflate: compressorHere() });
  assert.deepEqual(compressorProblem({ compressor: compressorHere() }), []);
  const [problem] = compressorProblem({ compressor: '9.9.9' });
  assert.match(problem, /^fflate \S+ here, 9\.9\.9 in the engine: set it in packages\/indexed-file\/package\.json$/);
});

test('only imports and references to the engine are changed, and a change that does nothing is noticed', () => {
  const text = "// Rules (design §2.2).\nimport { a } from '@foliwake/indexed-file';\n";
  const here = "// Rules.\nimport { a } from '@foliwake/indexed-file/format';\n";
  assert.equal(changed('packages/cli/src/tabular-core', text), here);
  assert.equal(uselessChanges([{ to: 'packages/cli/src/tabular-core', text }]).length, CHANGES.length - 2);
});

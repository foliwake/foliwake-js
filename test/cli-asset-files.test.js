// The local half of `foliwake asset` is the engine's own code (tools/asset-files-sync.mjs): caches, the pointer file
// and its .gitignore line. What this package adds of its own here: the links of pages.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

import { dataLinksOf } from '../packages/cli/dist/files/page-links.js';
import { LOCAL_DIR, MODULES, REWRITES, changedModules, readRecord } from '../tools/asset-files-sync.mjs';
import { original, sha256 } from '../tools/indexed-file-sync.mjs';

test('the copied modules are the ones of the recorded engine commit, never edited by hand', () => {
  const record = readRecord();
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(record.modules), [...MODULES]);
  assert.deepEqual(readdirSync(LOCAL_DIR).sort(), [...MODULES]);
  for (const file of MODULES) {
    const text = readFileSync(path.join(LOCAL_DIR, file), 'utf8');
    assert.equal(sha256(original(file, text, REWRITES)), record.modules[file], file);
  }
});

test('the check before a release names the modules that the engine has changed', () => {
  const engineText = (file) => original(file, readFileSync(path.join(LOCAL_DIR, file), 'utf8'), REWRITES);
  const texts = MODULES.map((file) => [file, engineText(file)]);
  assert.deepEqual(changedModules({ texts }), []);
  texts[2][1] += '// changed';
  assert.deepEqual(changedModules({ texts }), [MODULES[2]]);
  const { license, changes } = readRecord();
  assert.equal(license, 'Apache-2.0');
  assert.deepEqual(changes, REWRITES);
});

describe('the data files a page links', () => {
  const links = (markdown) => dataLinksOf('guide/page.md', markdown);

  test('inline links and reference definitions, relative to the page, decoded', () => {
    assert.deepEqual(links('[a](./data/a.mp3) and [b](<../b c.csv> "title")'), ['guide/data/a.mp3', 'b c.csv']);
    assert.deepEqual(links('[a](a%20b.fwix), [c](c(1).csv)'), ['guide/a b.fwix', 'guide/c(1).csv']);
    assert.deepEqual(links('See [the file][f].\n\n[f]: ./f.geojson\n'), ['guide/f.geojson']);
  });

  test('no other addresses, no other types, nothing outside the folder', () => {
    assert.deepEqual(links('[a](https://x.example/a.mp3) [b](/b.mp3) [c](c.mp3?x=1) [d](../../d.mp3)'), []);
    assert.deepEqual(links('[a](./other.md) ![i](i.png) [broken](%zz.mp3) plain a.mp3'), []);
  });
});

// The local half of `foliwake asset` is the engine's own code (tools/asset-files-sync.mjs): caches, the pointer file
// and its .gitignore line. What this package adds of its own: the links of pages, and the progress for a person.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

import { dataLinksOf } from '../packages/cli/dist/files/page-links.js';
import { transferProgress } from '../packages/cli/dist/files/transfer-progress.js';
import { LOCAL_DIR, MODULES, REWRITES, readRecord } from '../tools/asset-files-sync.mjs';
import { original, sha256 } from '../tools/indexed-file-sync.mjs';

const MIB = 1024 * 1024;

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

describe('the progress', () => {
  function shown(isTTY, events) {
    const written = [];
    const progress = transferProgress({ isTTY, write: (text) => written.push(text) });
    for (const event of events) progress.show(event);
    progress.end();
    return written.join('');
  }
  const sending = (done) => ({ state: 'sending', file: 'a.mp3', done: done * MIB, total: 100 * MIB });

  test('a terminal: one line, rewritten, ended before anything else is printed', () => {
    const text = shown(true, [sending(50), sending(100), { state: 'checking', file: 'a.mp3' }]);
    const lines = [
      '\r\x1b[Ka.mp3: 50.0 of 100.0 MiB sent',
      '\r\x1b[Ka.mp3: 100.0 of 100.0 MiB sent\n',
      '\r\x1b[Ka.mp3: sent; waiting for the server to check the whole file\n',
    ];
    assert.equal(text, lines.join(''));
  });

  test('a log: one line for each tenth of the file, and one for a wait however long', () => {
    const events = Array.from({ length: 101 }, (_, done) => sending(done));
    const waits = Array.from({ length: 50 }, () => ({ state: 'checking', file: 'a.mp3' }));
    const lines = shown(undefined, [...events, ...waits]).trimEnd().split('\n');
    assert.equal(lines.length, 12);
    assert.equal(lines[1], 'a.mp3: 10.0 of 100.0 MiB sent');
  });
});

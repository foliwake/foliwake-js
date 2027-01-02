// What `foliwake asset` checks of an SVG on this computer before it sends it: the engine's own check
// (tools/svg-check-sync.mjs), with the code and the words of the server. The rules themselves are held by the tests of
// the engine.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { HeldFile } from '../packages/cli/dist/files/held-file.js';
import { isCheckedHere, requireSound } from '../packages/cli/dist/files/local-check.js';
import { SVG_MAX_BYTES } from '../packages/cli/dist/files/svg-check/limits.js';
import { sha256 } from '../tools/indexed-file-sync.mjs';
import { MODULES, SVG_DIR, changedModules, readRecord } from '../tools/svg-check-sync.mjs';
import { HARMFUL, drawn, svg } from './helpers/svg.js';

test('the copied modules are the ones of the recorded engine commit, never edited by hand', () => {
  const record = readRecord();
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual([record.license, record.changes, record.excerpts], ['Apache-2.0', [], ['limits.ts']]);
  assert.deepEqual(Object.keys(record.modules), [...MODULES]);
  const entries = readdirSync(SVG_DIR, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const here = entries.map((entry) => {
    return path.relative(SVG_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
  });
  assert.deepEqual(here.sort(), [...MODULES].sort());
  const texts = MODULES.map((file) => [file, readFileSync(path.join(SVG_DIR, file), 'utf8')]);
  for (const [file, text] of texts) assert.equal(sha256(text), record.modules[file], file);
  assert.deepEqual(changedModules({ texts }), []);
  texts[1][1] += '// changed';
  assert.deepEqual(changedModules({ texts }), [MODULES[1]]);
});

describe('an SVG on this computer', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-svg-'));
  });
  after(() => rm(root, { recursive: true, force: true }));

  async function checked(bytes) {
    const file = path.join(root, 'a.svg');
    await writeFile(file, bytes);
    await requireSound({ held: await HeldFile.at(file), ext: 'svg' });
  }
  const refusalOf = (bytes) =>
    checked(bytes).then(
      () => assert.fail('it was taken'),
      (error) => error,
    );

  test('is checked, and a drawing passes', async () => {
    assert.ok(isCheckedHere('svg'));
    await checked(drawn(1));
  });

  for (const [what, [text, why, line]] of Object.entries(HARMFUL)) {
    test(`refused with the code and the words of the server: ${what}`, async () => {
      const { status, code, message } = await refusalOf(text);
      assert.deepEqual([status, code], [422, 'CONTENT_DATA_INVALID']);
      assert.match(
        message,
        /^CONTENT_DATA_INVALID: The file cannot be a picture: .* Export it as plain SVG, .* as PNG\.$/,
      );
      assert.doesNotMatch(message, /\.\. /);
      assert.match(message, why);
      if (line !== null) assert.ok(message.includes(`(line ${line})`), message);
    });
  }

  test('one over 5 MB is refused without being read, and one that draws without end with its own words', async () => {
    const large = await refusalOf(Buffer.alloc(SVG_MAX_BYTES + 1, ' '));
    assert.equal(large.code, 'CONTENT_DATA_TOO_LARGE');
    assert.match(large.message, /an SVG picture is at most 5 MB/);
    const levels = Array.from({ length: 30 }, (_, at) => {
      const uses = at === 0 ? '<path/>' : `<use href="#l${at - 1}"/>`.repeat(2);
      return `<g id="l${at}">${uses}</g>`;
    });
    const began = performance.now();
    const endless = await refusalOf(svg(levels.join('')));
    assert.equal(endless.code, 'CONTENT_DATA_TOO_LARGE');
    assert.match(endless.message, /more than 100000 parts to draw/);
    assert.ok(performance.now() - began < 2_000);
  });
});

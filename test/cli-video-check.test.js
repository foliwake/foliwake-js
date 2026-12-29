// What `foliwake asset` checks of a video on this computer before it sends it: the engine's own check of the boxes of
// an MP4 file (tools/video-check-sync.mjs), which reads headers only, and the notes on a video that is taken and plays
// late or not everywhere.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { HeldFile } from '../packages/cli/dist/files/held-file.js';
import { isCheckedHere, requireSound } from '../packages/cli/dist/files/local-check.js';
import { NOTE_READS, videoNotes } from '../packages/cli/dist/files/video-notes.js';
import { original, sha256 } from '../tools/indexed-file-sync.mjs';
import { MODULES, MP4_DIR, REWRITES, changedModules, readRecord } from '../tools/video-check-sync.mjs';
import { box, cutVideo, ftyp, goodVideo, lateVideo, longHeader, moov, track } from './helpers/video.js';

const GIB = 1024 ** 3;

test('the copied modules are the ones of the recorded engine commit, never edited by hand', () => {
  const record = readRecord();
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual([record.license, record.changes], ['Apache-2.0', REWRITES]);
  assert.deepEqual(Object.keys(record.modules), [...MODULES]);
  assert.deepEqual(readdirSync(MP4_DIR).sort(), [...MODULES]);
  const engineText = (file) => original(file, readFileSync(path.join(MP4_DIR, file), 'utf8'), REWRITES);
  for (const file of MODULES) assert.equal(sha256(engineText(file)), record.modules[file], file);
  const texts = MODULES.map((file) => [file, engineText(file)]);
  assert.deepEqual(changedModules({ texts }), []);
  texts[1][1] += '// changed';
  assert.deepEqual(changedModules({ texts }), [MODULES[1]]);
});

describe('a video on this computer', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-video-'));
  });
  after(() => rm(root, { recursive: true, force: true }));

  async function placed(name, bytes) {
    const file = path.join(root, name);
    await writeFile(file, bytes);
    return file;
  }
  const checked = async (file) => requireSound({ held: await HeldFile.at(file), ext: 'mp4' });

  test('the formats that are checked here', () => {
    assert.deepEqual(['mp4', 'fwix', 'fwdl', 'mp3', 'png', 'toString'].map(isCheckedHere), [
      true,
      ...Array(5).fill(false),
    ]);
  });

  test('a complete one passes, wherever its index stands', async () => {
    for (const bytes of [goodVideo(), lateVideo()]) await checked(await placed('taken.mp4', bytes));
  });

  const REFUSED = {
    'another format': [Buffer.from('no video at all'), /^CONTENT_DATA_INVALID: The file is not an MP4 file\. Export/],
    nothing: [Buffer.alloc(0), /is not an MP4 file/],
    'one that was cut off': [cutVideo(), /is cut off or damaged/],
    'one without its index': [Buffer.concat([ftyp(), box('mdat', ['x'])]), /has no index \(moov\)/],
    'sound alone': [Buffer.concat([ftyp(), moov(track('mp4a', 'soun'))]), /has no video track/],
  };
  for (const [what, [bytes, message]] of Object.entries(REFUSED)) {
    test(`refused with the code and the words of the server: ${what}`, async () => {
      const file = await placed('refused.mp4', bytes);
      await assert.rejects(checked(file), (error) => {
        assert.deepEqual([error.status, error.code], [422, 'CONTENT_DATA_INVALID']);
        assert.match(error.message, message);
        return true;
      });
      assert.deepEqual(await videoNotes(file), [], 'nothing is noted of a file that is refused');
    });
  }

  test('one of 3 GiB is checked by a few reads of its headers', async () => {
    const file = path.join(root, 'large.mp4');
    const handle = await open(file, 'w');
    const [start, index] = [Buffer.concat([ftyp(), longHeader('mdat', 3 * GIB)]), moov(track())];
    const indexAt = ftyp().length + 3 * GIB;
    await handle.write(start, 0, start.length, 0);
    await handle.write(index, 0, index.length, indexAt); // the pictures between are a hole of the file
    await handle.close();
    const held = await HeldFile.at(file);
    assert.equal(held.size, indexAt + index.length);
    const reads = [];
    const look = (read) =>
      held.look(({ size, readInto }) =>
        read({ size, readInto: (offset, target) => (reads.push(target.byteLength), readInto(offset, target)) }),
      );
    await requireSound({ held: { look }, ext: 'mp4' });
    assert.ok(Math.max(...reads) <= 256 && reads.length < 50, String(reads));
    assert.equal((await videoNotes(file)).length, 1, 'its index is at the end');
  });

  test('nothing to say of an index at the start and H.264 pictures', async () => {
    assert.deepEqual(await videoNotes(await placed('good.mp4', goodVideo())), []);
  });

  test('an index at the end: the command that moves it', async () => {
    const file = await placed("late turn's.MP4", lateVideo());
    const [note, ...more] = await videoNotes(file);
    assert.deepEqual(more, []);
    assert.match(note, /its index \(moov\) stands after the pictures, so it starts late\. `ffmpeg -i '/);
    assert.match(
      note,
      /turn'\\''s\.MP4' -map 0 -c copy -movflags \+faststart '.*turn'\\''s\.faststart\.mp4'` makes a copy/,
    );
  });

  test('other pictures than H.264, by the first video track', async () => {
    const hevc = Buffer.concat([ftyp(), moov(track('mp4a', 'soun'), track('hvc1'), track('avc1')), box('mdat')]);
    const [note, ...more] = await videoNotes(await placed('hevc.mp4', hevc));
    assert.deepEqual(more, []);
    assert.match(note, /its pictures are not H\.264 but "hvc1", which some browsers do not play/);
  });

  test('no note of a video with very many boxes: the look at it ends after so many reads', async () => {
    const many = Buffer.concat(Array(100_000).fill(box('free')));
    const inTheTable = box('stbl', [many, box('stsd', [Buffer.alloc(8), box('hvc1', Buffer.alloc(78))])]);
    const handler = box('hdlr', [Buffer.alloc(8), 'vide', Buffer.alloc(12)]);
    const index = moov(box('trak', [box('mdia', [handler, box('minf', [inTheTable])])]));
    const CASES = {
      'below its index, which the check passes': Buffer.concat([ftyp(), box('mdat'), index]),
      'in the file, which the check looks at': Buffer.concat([
        ftyp(),
        box('mdat'),
        many.subarray(0, 8 * 50_000),
        moov(track()),
      ]),
    };
    for (const [what, bytes] of Object.entries(CASES)) {
      const file = await placed('many.mp4', bytes);
      await checked(file);
      const began = performance.now();
      assert.deepEqual(await videoNotes(file), [], what);
      assert.ok(performance.now() - began < 5_000, what);
    }
    assert.ok(NOTE_READS <= 5_000);
  });

  test('a track that does not describe its pictures is not judged', async () => {
    const mdia = box('mdia', [box('hdlr', [Buffer.alloc(8), 'vide', Buffer.alloc(12)])]);
    const bytes = Buffer.concat([ftyp(), moov(box('trak', [mdia]))]);
    assert.deepEqual(await videoNotes(await placed('bare.mp4', bytes)), []);
  });
});

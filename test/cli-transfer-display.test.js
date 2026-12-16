// The progress of uploads and downloads (`foliwake asset`, `foliwake preview`): one line in a terminal that fits its
// window, few plain lines in a log, and a sum for several files.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { TransferDisplay } from '../packages/cli/dist/files/transfer-display.js';
import { columnsOf, terminalLine } from '../packages/cli/dist/files/transfer-text.js';

const MB = 1_000_000;
const FILE = 'content/data/openings-2013-01.fwix';
const CLEAR = '\r\x1b[K';

/** A display with a clock of its own; `at(seconds, event)` shows an event at that time. */
function displayOf({ isTTY = true, columns = 80, env = { NO_COLOR: '1' }, plain = false } = {}) {
  const written = [];
  let now = 0;
  const output = { isTTY, columns, write: (text) => written.push(text) };
  const display = new TransferDisplay({ output, plain, env, now: () => now });
  const at = (seconds, event) => {
    now = seconds * 1000;
    display.show(event);
  };
  return { display, output, written, at };
}

const sending = (done, total = 100, file = FILE) => ({ state: 'sending', file, done: done * MB, total: total * MB });

/** Shows events and always ends the display, whose timer would keep nothing alive but the test's output. */
function shown(options, events) {
  const { display, written, at } = displayOf(options);
  try {
    for (const [seconds, event] of events) at(seconds, event);
  } finally {
    display.finish();
  }
  return written;
}

describe('in a terminal', () => {
  test('one line: name, bar, percent, amount, speed and time left; taken away at the end', () => {
    const written = shown({ columns: 120 }, [
      [0, sending(0)],
      [2, sending(40)],
    ]);
    const line = `openings-2013-01.fwix  ████████░░░░░░░░░░░░   40%  40.0 of 100.0 MB  20.0 MB/s  3 s left`;
    assert.equal(written[1], `${CLEAR}${line}`);
    assert.equal(written.at(-1), CLEAR);
  });

  test('the speed is the one of this run and of the last seconds, also after a resumed upload', () => {
    const events = [0, 5, 10, 15, 20, 25].map((second) => [second, sending(50 + second / 5, 100)]);
    assert.match(shown({}, events).at(-2), /55%.*200\.0 kB\/s/);
  });

  test('then the check on the server: its progress when the server gives one, else the time', () => {
    const checking = { state: 'checking', file: FILE };
    const written = shown({}, [
      [0, checking],
      [72, checking],
      [73, { ...checking, progress: { done: 1, total: 4 } }],
    ]);
    assert.equal(written[1], `${CLEAR}openings-2013-01.fwix  checking on the server  1 min 12 s`);
    assert.match(written[2], /checking on the server {2}█████░{15} {3}25% {2}1 min 13 s$/);
  });

  test('a narrow window: never wider than the window, the name and the percent stay longest', () => {
    const amount = { done: 4 * MB, total: 100 * MB };
    const view = { file: FILE, state: 'sending', amount, speed: 2 * MB, elapsedMs: 0 };
    for (let columns = 4; columns < 130; columns += 1) {
      const line = terminalLine(view, columns);
      assert.ok(columnsOf(line) <= columns, `${columns}: ${line}`);
      assert.match(line, /4%/, `${columns}`);
    }
    assert.match(terminalLine(view, 34), /^….*\.fwix {4}4% {2}48 s left$/);
    assert.equal(columnsOf('数据.mp3'), 8);
    const strange = terminalLine({ ...view, file: 'a\x1b[2Jb\n.mp3' }, 100);
    assert.match(strange, /^a\?\[2Jb\?\.mp3/, 'a file name cannot control the terminal');
  });

  test('the window is measured again for each line', () => {
    const { display, output, written, at } = displayOf({ columns: 120 });
    at(0, sending(10));
    output.columns = 30;
    at(1, sending(20));
    display.clear();
    assert.ok(columnsOf(written[1].replace(CLEAR, '')) < 30);
  });

  test('colour only without NO_COLOR; nothing is rewritten in a dumb terminal', () => {
    const events = [[0, sending(50)]];
    assert.match(shown({ columns: 120, env: {} }, events)[0], /\x1b\[36m█+░+\x1b\[39m/);
    assert.doesNotMatch(shown({ columns: 120 }, events)[0].replace(CLEAR, ''), /\x1b/);
    assert.deepEqual(shown({ env: { TERM: 'dumb' } }, events), []);
  });

  test('many events are not many lines', () => {
    const events = Array.from({ length: 1000 }, (_, index) => [index / 1000, sending(index / 10)]);
    assert.ok(shown({}, events).length <= 12);
  });
});

describe('in a log, and with --json', () => {
  for (const options of [{ isTTY: false }, { isTTY: true, plain: true }]) {
    test(`a 2 GB file has a line for each tenth (${JSON.stringify(options)})`, () => {
      const events = Array.from({ length: 2001 }, (_, index) => [index / 10, sending(index, 2000)]);
      const written = shown(options, events);
      assert.equal(written.length, 10);
      assert.equal(written[0], `${FILE}: 10%, 0.2 of 2.0 GB sent, 10.0 MB/s, 3 min 0 s left\n`);
      assert.doesNotMatch(written.join(''), /\x1b|\r/);
    });
  }

  test('a slow transfer is not silent, and its lines get rarer', () => {
    const events = Array.from({ length: 3600 }, (_, second) => [second, sending(second / 1000, 2000)]);
    const written = shown({ isTTY: false }, events);
    assert.ok(written.length >= 5 && written.length <= 16, `${written.length} lines in an hour`);
  });

  test('a long check is named after two seconds, a fast transfer not at all', () => {
    const checking = { state: 'checking', file: FILE };
    const events = Array.from({ length: 21 }, (_, second) => [second, checking]);
    assert.deepEqual(shown({ isTTY: false }, events), [`${FILE}: checking on the server, 2 s\n`]);
    assert.deepEqual(shown({ isTTY: false }, [[0, sending(0)], [1, sending(100)]]), []);
  });
});

test('several files get one line of their sum', () => {
  const events = [
    [0, sending(0, 100, 'a.mp3')],
    [5, sending(100, 100, 'a.mp3')],
    [5, sending(50, 100, 'b.mp3')],
    [10, sending(100, 100, 'b.mp3')],
  ];
  assert.equal(shown({}, events).at(-1), '2 files, 150.0 MB sent in 10 s.\n');
});

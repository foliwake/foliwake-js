// Ctrl-C while one owner of the signal leaves (a progress line that is taken away, a sign-in that ends): it is not
// lost, also when nobody or somebody else comes next. A signal that has arrived waits for the event loop. Each case
// runs in a process of its own, which signals itself and lets the owner go in the same turn, so that the moment is
// always the same.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, test } from 'node:test';

const dist = (file) => JSON.stringify(new URL(`../packages/cli/dist/files/${file}`, import.meta.url).href);

/** The process of each case: `went on` is printed when the signal did not end it. */
const START = `
import { onInterrupt, takeInterrupt } from ${dist('interrupt.js')};
import { TransferDisplay } from ${dist('transfer-display.js')};
const say = (text) => process.stdout.write(text + '\\n');
const interrupt = (signal = 'SIGINT') => process.kill(process.pid, signal);
const later = (work) => new Promise((resolve) => setTimeout(() => resolve(work?.()), 300));
const display = () => {
  const output = { isTTY: true, columns: 80, write: () => {} };
  const shown = new TransferDisplay({ output, env: { NO_COLOR: '1' } });
  shown.show({ state: 'sending', file: 'a.png', done: 1, total: 2 });
  return shown;
};
`;

async function run(body) {
  const source = `${START}\n${body}\nawait later();\nsay('went on');`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  const signal = await new Promise((resolve) => child.on('close', (_code, by) => resolve(by)));
  return { signal, said: stdout.split('\n').slice(0, -1) };
}

describe('a signal just as its owner leaves', () => {
  test('the progress line is taken away: the command ends', async () => {
    assert.deepEqual(await run(`const shown = display(); interrupt(); shown.clear();`), { signal: 'SIGINT', said: [] });
  });

  test('SIGTERM too', async () => {
    const ended = await run(`const release = onInterrupt(() => say('cleaned')); interrupt('SIGTERM'); release();`);
    assert.deepEqual(ended, { signal: 'SIGTERM', said: [] });
  });

  test('another owner comes in the same moment: its cleanup runs, not that of the first', async () => {
    const ended = await run(`
      const release = onInterrupt(() => say('first'));
      interrupt();
      release();
      onInterrupt(() => say('second'));`);
    assert.deepEqual(ended, { signal: 'SIGINT', said: ['second'] });
  });

  test('work that Ctrl-C only cancels has just ended: the command ends', async () => {
    const ended = await run(`const release = takeInterrupt(() => say('cancelled')); interrupt(); release();`);
    assert.deepEqual(ended, { signal: 'SIGINT', said: [] });
  });
});

describe('an owner that is there', () => {
  test('all cleanups run, the last one first, and the process ends by the signal', async () => {
    const ended = await run(`onInterrupt(() => say('first')); onInterrupt(() => say('second')); interrupt();`);
    assert.deepEqual(ended, { signal: 'SIGINT', said: ['second', 'first'] });
  });

  test('taken: the process goes on, and the next Ctrl-C after it ends the process', async () => {
    const ended = await run(`
      const release = takeInterrupt(() => { release(); say('cancelled'); });
      interrupt();
      await later(() => say('still there'));
      interrupt();`);
    assert.deepEqual(ended, { signal: 'SIGINT', said: ['cancelled', 'still there'] });
  });

  test('a listener of somebody else gets the signal once, when nothing is registered here', async () => {
    const ended = await run(`
      onInterrupt(() => say('cleaned'))();
      process.on('SIGINT', () => say('theirs'));
      interrupt();`);
    assert.deepEqual(ended, { signal: null, said: ['theirs', 'went on'] });
  });

  const HOST = `process.once('SIGINT', () => setTimeout(() => (say('shut down'), process.exit(0)), 200));`;
  const NOTHING = `onInterrupt(() => say('cleaned'))();`;
  const hosts = {
    'a host that was there first': [`${HOST} ${NOTHING}`, ['shut down']],
    'a host that came later': [`${NOTHING} ${HOST}`, ['shut down']],
    'a host during work of ours': [`${HOST} onInterrupt(() => say('cleaned'));`, ['cleaned', 'shut down']],
  };
  for (const [name, [setUp, said]] of Object.entries(hosts)) {
    test(`${name} listens once and ends in its own time`, async () => {
      assert.deepEqual(await run(`${setUp} interrupt();`), { signal: null, said });
    });
  }

  test('nobody is left: the process still ends by itself', async () => {
    const ended = await run(`onInterrupt(() => say('cleaned'))();`);
    assert.deepEqual(ended, { signal: null, said: ['went on'] });
  });
});

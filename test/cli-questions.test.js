// Who can be asked is decided by the streams that a question is drawn on (packages/cli/src/terminal.ts): stderr for
// most commands, stdout for `foliwake docker` and `foliwake create`. --interactive asks nobody who is not there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BIN, CLEAN_ENV, cliHome } from './helpers/cli.js';

/** `create` looks for a server in Docker on this computer: here there is none. */
const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));
const CONTEXT = new URL('../packages/cli/dist/docker/process-context.js', import.meta.url).href;

let home;
before(async () => {
  home = await cliHome();
});
after(() => home.cleanup());

/**
 * Node with these streams passing for a terminal where nobody types: a command that waits is ended (code null), at
 * once when `awaited` was asked on stdout.
 */
function runAttended(streams, args, awaited = null) {
  const marked = [
    `for (const name of ${JSON.stringify(streams)}) process[name].isTTY = true;`,
    'for (const name of ["stdout", "stderr"]) process[name].getWindowSize = () => [120, 40];',
    'process.stdin.setRawMode = () => process.stdin;',
  ];
  const loaded = `data:text/javascript,${encodeURIComponent(marked.join('\n'))}`;
  const child = spawn(process.execPath, ['--import', loaded, ...args], {
    cwd: home.cwd,
    env: { ...CLEAN_ENV, ...home.env, NO_COLOR: '1', PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}` },
    timeout: 20_000,
    killSignal: 'SIGKILL',
  });
  let [stdout, stderr] = ['', ''];
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    if (awaited !== null && stdout.includes(awaited)) child.kill('SIGKILL');
  });
  return new Promise((resolve) => child.on('close', (code) => resolve({ code, stdout, stderr })));
}

test('docker: questions are drawn on stdout and asked only when that is a terminal: not with `| tee`', async () => {
  const script = `
    const { processDockerContext } = await import(${JSON.stringify(CONTEXT)});
    const asks = [undefined, true, false].map((flag) => processDockerContext(flag).interactive);
    console.log(JSON.stringify([asks, processDockerContext(undefined).prompts.output === process.stdout]));`;
  const asksWith = async (streams) =>
    JSON.parse((await runAttended(streams, ['--input-type=module', '--eval', script])).stdout);
  assert.deepEqual(await asksWith(['stdin', 'stderr']), [[false, false, false], true]);
  assert.deepEqual(await asksWith(['stdin', 'stdout']), [[true, true, false], true]);
});

const CONNECT = 'Connect to a Foliwake server?';
const create = (folder) => [BIN, 'create', folder, '--site', 'my-site', '--no-git', '--no-storybook', '--no-react'];

test('create: with a piped stdout the connect step asks nobody, also with --interactive', async () => {
  for (const [folder, flags] of [
    ['piped', []],
    ['forced', ['--interactive']],
  ]) {
    const run = await runAttended(['stdin', 'stderr'], [...create(folder), '--template', 'minimal', ...flags]);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /foliwake connect --create/);
    assert.ok(!`${run.stdout}${run.stderr}`.includes(CONNECT), run.stderr);
  }
});

test('create: with stderr in a file the connect step asks on stdout, where it is seen', async () => {
  const run = await runAttended(['stdin', 'stdout'], [...create('seen'), '--template', 'minimal'], CONNECT);
  assert.ok(run.stdout.includes(CONNECT), run.stdout + run.stderr);
  assert.ok(!run.stderr.includes(CONNECT), run.stderr);
});

test('login --json asks nobody for a server', async () => {
  const run = await runAttended(['stdin', 'stderr'], [BIN, 'login', '--json']);
  assert.notEqual(run.code, 0);
  assert.notEqual(run.code, null, 'it did not wait');
  assert.match(JSON.parse(run.stdout).error.message, /Name the server to sign in to/);
  assert.doesNotMatch(run.stderr, /Address of your/);
});

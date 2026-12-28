// What a person sees while a `docker` command works (packages/cli/src/docker/step.ts, images.ts): every longer step
// is named, a download shows its progress in a terminal, a log gets plain lines, and Ctrl-C during a download leaves
// nothing behind. Against the fake engine; a signal goes to a process of its own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DockerFailure } from '../packages/cli/dist/docker/context.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { discoverInstances } from '../packages/cli/dist/docker/instance.js';
import { step } from '../packages/cli/dist/docker/step.js';
import { runConfigure, runUpdate } from '../packages/cli/dist/docker/update.js';
import { BIN, cliHome, runCli } from './helpers/cli.js';
import { FakeDocker, fakeContext } from './helpers/fake-docker.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));
const SERVER = 'ghcr.io/foliwake/foliwake:main';
const OWNER = { ownerEmail: 'you@example.com' };
/** Any control character but the end of a line. */
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/;

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));

function context(options) {
  const made = fakeContext(options);
  cleanups.push(made.remove);
  return made;
}

/** The same with a terminal on stderr: `drawn()` is everything written there, lines and rewritten ones. */
function terminalContext(options, terminal = {}) {
  const made = context(options);
  const written = [];
  const output = { isTTY: true, columns: 80, write: (text) => written.push(text) };
  made.ctx.progress = { output, ...terminal };
  made.ctx.env.TERM = 'xterm';
  made.ctx.err = (line = '') => written.push(`${line}\n`);
  return { ...made, drawn: () => written.join('') };
}

const pulls = (docker) => docker.calls.filter((call) => call.args[0] === 'pull');
const pulledImages = (docker) => pulls(docker).map((call) => call.args.at(-1).replace(/@.*/, ''));
const settings = (made, file) => path.join(made.dir, 'docker', 'foliwake', file);

describe('a named step', () => {
  let clock = 0;
  before(() => mock.timers.enable({ apis: ['setInterval'] }));
  after(() => mock.timers.reset());

  function pass(seconds) {
    for (let i = 0; i < seconds; i++) {
      clock += 1000;
      mock.timers.tick(1000);
    }
  }

  const WORDS = { doing: 'Starting it', done: 'Started it' };

  test('in a terminal: one line that counts the seconds, then what was done', async () => {
    const made = terminalContext({}, { now: () => clock });
    await step(made.ctx, WORDS, async () => pass(2));
    const lines = ['Starting it …', 'Starting it … 1 s', 'Starting it … 2 s', 'Started it in 2 s.\n'];
    assert.equal(made.drawn(), lines.map((line) => `\r\x1b[K${line}`).join(''));
  });

  test('a narrow terminal: the line never fills it, so it is never wrapped', async () => {
    const made = terminalContext({}, { now: () => clock });
    made.ctx.progress.output.columns = 20;
    await step(made.ctx, { doing: 'Starting something with a long name' }, async () => pass(1));
    assert.equal(made.drawn(), '\r\x1b[KStarting somethi… …\r\x1b[KStarting som… … 1 s\r\x1b[K');
  });

  const LOG = [
    'Starting it …',
    'Starting it … 30 s',
    'Starting it … 1 min 30 s',
    'Starting it … 3 min 30 s',
    'Started it in 4 min 0 s.',
  ];

  test('in a log: a line before and after, and seldom one between', async () => {
    const made = context();
    made.ctx.progress = { output: { write: () => assert.fail('nothing is drawn') }, now: () => clock };
    await step(made.ctx, WORDS, async () => pass(240));
    assert.deepEqual(made.err, LOG);
  });

  test('plain lines were asked for (--json): the same in a terminal', async () => {
    const made = terminalContext({}, { now: () => clock, plain: true });
    await step(made.ctx, WORDS, async () => pass(240));
    assert.equal(made.drawn(), LOG.map((line) => `${line}\n`).join(''));
  });

  test('a failure: the step that failed stays readable, the reason is for the command', async () => {
    const made = terminalContext({}, { now: () => clock });
    await assert.rejects(
      step(made.ctx, WORDS, async () => {
        pass(3);
        throw new Error('no');
      }),
      /^Error: no$/,
    );
    assert.ok(made.drawn().endsWith('\r\x1b[KStarting it: failed after 3 s.\n'));
  });

  test('text of somebody else brings no control characters', async () => {
    const made = context();
    await step(made.ctx, { doing: 'Starting \x1b[2Jit' }, async () => {});
    assert.deepEqual(made.err, ['Starting \\u001b[2Jit …']);
  });
});

describe('install', () => {
  const ALL = { ...OWNER, traces: 'jaeger', cache: 'varnish' };

  test('without a terminal: plain lines before and after each step; stdout has the result only', async () => {
    const made = context({ docker: new FakeDocker({ images: {} }) });
    assert.equal(await runInstall(made.ctx, OWNER), 0);
    assert.match(made.err[0], /^Installing instance foliwake · /);
    assert.equal(made.err[1], `Its settings are in ${path.dirname(settings(made, '.env'))}.`);
    assert.deepEqual(made.err.slice(2, 7), [
      `Downloading ${SERVER} …`,
      `Downloaded ${SERVER}.`,
      'Starting foliwake until it is healthy …',
      'Started foliwake, healthy.',
      'Reading the sign-in link from the log of foliwake …',
    ]);
    assert.match(made.out[0], /^Foliwake is ready at /);
    assert.doesNotMatch(made.text(), CONTROL);
    assert.deepEqual(pulls(made.docker)[0].args, ['pull', '--quiet', SERVER]);
  });

  test('in a terminal: docker draws the progress of the download, after its name', async () => {
    const made = terminalContext();
    assert.equal(await runInstall(made.ctx, OWNER), 0);
    const [pull] = pulls(made.docker);
    assert.deepEqual([pull.args, pull.shown], [['pull', SERVER], true]);
    const drawn = made.drawn();
    assert.ok(drawn.includes(`Downloading ${SERVER} …\nDownloaded ${SERVER}.\n\r\x1b[KStarting foliwake`), drawn);
  });

  test('TERM=dumb: no line is rewritten and docker draws nothing', async () => {
    const made = terminalContext();
    made.ctx.env.TERM = 'dumb';
    assert.equal(await runInstall(made.ctx, OWNER), 0);
    assert.doesNotMatch(made.drawn(), CONTROL);
    assert.ok(!pulls(made.docker).some((call) => call.shown));
  });

  test('Varnish and Jaeger are downloaded in the same step, not by `up`', async () => {
    const made = context();
    assert.equal(await runInstall(made.ctx, ALL), 0);
    assert.deepEqual(pulledImages(made.docker), [SERVER, 'jaegertracing/jaeger:2.22.0', 'varnish:9.0.4']);
    assert.ok(made.err.includes('Downloading varnish:9.0.4 …'), 'the digest is not shown');
    assert.deepEqual(made.docker.pulledByUp, []);
  });

  test('an image pinned by its digest is not downloaded again', async () => {
    const made = context();
    await runInstall(made.ctx, ALL);
    await runInstall(made.ctx, { ...ALL, name: 'second' });
    assert.deepEqual(pulledImages(made.docker).slice(3), [SERVER]);
  });

  test('a failed download in a terminal: the reason with the sign-in hint, and no files', async () => {
    const made = terminalContext();
    made.docker.pullFails = 'Error response from daemon: denied';
    await assert.rejects(runInstall(made.ctx, OWNER), (error) => {
      assert.ok(error instanceof DockerFailure);
      assert.match(
        error.message,
        /^Could not pull ghcr\.io\S+: Error response from daemon: denied The image is private/,
      );
      assert.match(error.message, /docker login ghcr\.io -u <GitHub user>/);
      return true;
    });
    assert.ok(made.drawn().endsWith(`Downloading ${SERVER}: failed.\n`));
    assert.ok(!existsSync(settings(made, '')));
  });

  test('a failed download of Varnish stops the install too: nothing starts, and no files', async () => {
    const made = context();
    made.docker.pullFails = 'toomanyrequests: rate limit';
    made.docker.pullFailsFor = readTemplateImage('compose.varnish.yaml');
    await assert.rejects(runInstall(made.ctx, ALL), /^Error: Could not pull varnish:\S+: toomanyrequests: rate limit$/);
    assert.ok(!made.docker.calls.some((call) => call.args.includes('up')));
    assert.ok(!existsSync(settings(made, '')));
  });
});

function readTemplateImage(file) {
  const text = readFileSync(new URL(`../packages/cli/config/docker/${file}`, import.meta.url), 'utf8');
  return /^\s+image: (\S+)$/m.exec(text)[1];
}

describe('configure and update', () => {
  async function installed() {
    const made = context();
    await runInstall(made.ctx, OWNER);
    const [instance] = await discoverInstances(made.ctx);
    return { made, instance };
  }

  test('configure downloads what it adds, and only that', async () => {
    const { made, instance } = await installed();
    assert.equal(await runConfigure(made.ctx, instance, { cache: 'varnish' }), 0);
    assert.deepEqual(pulledImages(made.docker), [SERVER, 'varnish:9.0.4']);
    assert.deepEqual(made.docker.pulledByUp, []);
  });

  test('configure with a failed download: the settings are as they were, nothing is recreated', async () => {
    const { made, instance } = await installed();
    const before = ['.env', 'compose.yaml'].map((file) => readFileSync(settings(made, file), 'utf8'));
    const ups = () => made.docker.calls.filter((call) => call.args.includes('up')).length;
    const upsBefore = ups();
    made.docker.pullFails = 'no route to host';
    await assert.rejects(runConfigure(made.ctx, instance, { cache: 'varnish' }), /no route to host/);
    const now = ['.env', 'compose.yaml'].map((file) => readFileSync(settings(made, file), 'utf8'));
    assert.deepEqual(now, before);
    assert.equal(ups(), upsBefore);
  });

  test('update names the download, the backup, the start and the refresh', async () => {
    const { made, instance } = await installed();
    made.err.length = 0;
    made.docker.pullTo = 'sha256:bbbb2222';
    assert.equal(await runUpdate(made.ctx, instance, undefined), 0);
    assert.deepEqual(
      made.err.map((line) => line.replace(/ to \/.*(?= …$)/, '')),
      [
        `Downloading ${SERVER} …`,
        `Downloaded ${SERVER}.`,
        'Backing up the data of foliwake …',
        'Copying the backup …',
        'Starting foliwake until it is healthy …',
        'Started foliwake, healthy.',
        'Refreshing the cached pages of foliwake …',
      ],
    );
  });
});

const module = (file) => JSON.stringify(new URL(file, import.meta.url).href);

/** A process that installs, and stops itself with a signal during a download. */
const START = `
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { runInstall } from ${module('../packages/cli/dist/docker/install.js')};
import { discoverInstances } from ${module('../packages/cli/dist/docker/instance.js')};
import { runUpdate } from ${module('../packages/cli/dist/docker/update.js')};
import { fakeContext } from ${module('./helpers/fake-docker.js')};
const made = fakeContext();
process.on('exit', () => made.remove());
const say = (text) => process.stdout.write(text + '\\n');
made.ctx.err = say;
const folder = path.join(made.dir, 'docker', 'foliwake');
const files = () => ['.env', 'compose.yaml'].map((file) => readFileSync(path.join(folder, file), 'utf8')).join();
const request = { ownerEmail: 'you@example.com' };
const kill = process.kill.bind(process);
/** Says what the CLI left, in the moment the process ends by the signal. */
const onEnd = (look) => {
  process.kill = (...args) => (look(), made.remove(), kill(...args));
};
const stopDuringPull = (signal) => {
  made.docker.pullHangs = true;
  setTimeout(() => kill(process.pid, signal), 1500);
};
`;

function runScript(body) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', `${START}\n${body}`], {
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 30_000,
    killSignal: 'SIGKILL',
  });
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  return new Promise((resolve) => {
    child.on('close', (_code, signal) => resolve({ signal, said: stdout.split('\n').slice(0, -1) }));
  });
}

describe('a signal during the download', () => {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    test(`${signal} during an install: the new settings go, which is said`, async () => {
      const ended = await runScript(`
        onEnd(() => say('folder: ' + existsSync(folder)));
        stopDuringPull('${signal}');
        await runInstall(made.ctx, request);`);
      assert.equal(ended.signal, signal);
      assert.deepEqual(ended.said.slice(-4), [
        `Downloading ${SERVER} …`,
        `Downloading ${SERVER}: stopped.`,
        'Nothing was installed.',
        'folder: false',
      ]);
    });
  }

  test('during an update: the settings that were there come back', async () => {
    const ended = await runScript(`
      await runInstall(made.ctx, request);
      const [instance] = await discoverInstances(made.ctx);
      const before = files();
      onEnd(() => say('the same: ' + (files() === before)));
      stopDuringPull('SIGINT');
      await runUpdate(made.ctx, instance, 'example.com/other:1');`);
    assert.equal(ended.signal, 'SIGINT');
    assert.deepEqual(ended.said.slice(-3), [
      'Downloading example.com/other:1: stopped.',
      'The settings of foliwake are as they were.',
      'the same: true',
    ]);
  });
});

describe('the real docker command line', () => {
  let home;
  let log;
  let env;
  before(async () => {
    home = await cliHome();
    log = path.join(home.root, 'docker-calls.jsonl');
    const PATH = `${FAKE_BIN}${path.delimiter}${process.env.PATH}`;
    env = { ...home.env, PATH, FAKE_DOCKER_LOG: log, FAKE_DOCKER_NO_IMAGE: '1' };
  });
  after(() => home.cleanup());

  /** `execDocker.shown(['pull', 'x'])` in a process of its own: its stderr is where docker draws. */
  async function shown(more = {}) {
    const runner = module('../packages/cli/dist/docker/runner.js');
    const source = `import { execDocker } from ${runner};
      process.stdout.write(JSON.stringify(await execDocker.shown(['pull', 'x'])));`;
    const options = { env: { ...process.env, ...env, ...more }, timeout: 20_000 };
    const child = spawn(process.execPath, ['--input-type=module', '--eval', source], options);
    const said = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].on('data', (chunk) => (said[name] += chunk));
    await new Promise((resolve) => child.on('close', resolve));
    return { result: JSON.parse(said.stdout), stderr: said.stderr };
  }

  test('a pull that is shown: its progress on stderr, its error kept for the message', async () => {
    const good = await shown();
    assert.deepEqual(good, { result: { code: 0, stdout: '', stderr: '' }, stderr: 'fake progress of x\n' });
    const bad = await shown({ FAKE_DOCKER_PULL_STDERR: 'denied' });
    assert.deepEqual(bad, { result: { code: 1, stdout: '', stderr: 'denied' }, stderr: 'fake progress of x\n' });
  });

  test('dev downloads its image as a step before it runs', async () => {
    const run = await runCli(['dev', '--port', '3127'], { env, cwd: home.cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.ok(run.stderr.includes(`Downloading ${SERVER} …\nDownloaded ${SERVER}.\n`), run.stderr);
    assert.doesNotMatch(run.stderr, CONTROL);
    assert.equal(run.stdout, 'fake dev: started and stopped\n');
  });

  test('dev with a failed download: the sign-in hint', async () => {
    const more = { FAKE_DOCKER_PULL_STDERR: 'denied' };
    const run = await runCli(['dev', '--port', '3128'], { env: { ...env, ...more }, cwd: home.cwd });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /Could not pull ghcr\.io\S+: denied The image is private: .*docker login ghcr\.io/);
  });

  const hanging = async () => {
    const lines = (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean);
    return lines.map((line) => JSON.parse(line).pulling).find(Boolean);
  };

  async function until(check) {
    for (let i = 0; i < 200; i++) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return assert.fail('did not happen in 10 s');
  }

  const isGone = (pid) => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  };

  test('a signal to the command alone ends the docker process of the download too', async () => {
    const options = { cwd: home.cwd, env: { ...process.env, ...env, FAKE_DOCKER_PULL_HANGS: '1' }, timeout: 30_000 };
    const child = spawn(process.execPath, [BIN, 'dev', '--port', '3129'], options);
    const ended = new Promise((resolve) => child.on('close', (_code, signal) => resolve(signal)));
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const pid = await until(hanging);
    child.kill('SIGINT');
    assert.equal(await ended, 'SIGINT');
    assert.ok(stderr.endsWith(`Downloading ${SERVER}: stopped.\n`), stderr);
    await until(() => isGone(pid));
  });
});

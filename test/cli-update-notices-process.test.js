// The update notices of @foliwake/cli across process and network boundaries, against stub origins on 127.0.0.1:
// the GET of the checks (its headers, deadline and limits), the detached worker, checks claimed by commands running
// at once, the lines written at exit, and which commands name a server at all. Nothing here reaches the npm
// registry: every settings folder has a fresh npm check, so no command launches one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CHECK_INTERVAL_MS, attemptFile, latestAnswer, slotOf } from '../packages/cli/dist/update/check-cache.js';
import { MAX_BODY_BYTES, getText } from '../packages/cli/dist/update/http-get.js';
import { CI_VARIABLES } from '../packages/cli/dist/update/notices.js';

const CLI_DIR = fileURLToPath(new URL('../packages/cli/', import.meta.url));
const DIST = path.join(CLI_DIR, 'dist');
const moduleUrl = (file) => JSON.stringify(pathToFileURL(path.join(DIST, file)).href);

/** A stub origin: `handle(req, res)` answers; `requests` records method, path and headers; `sockets` the open ones. */
async function stubOrigin(handle) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, path: req.url, headers: req.headers });
    handle(req, res);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return { origin, requests, sockets, close };
}

/** Writes slowly and never ends, until the client goes away. */
function endless(res) {
  const timer = setInterval(() => res.write('x'), 20);
  res.on('close', () => clearInterval(timer));
}

/** The latest answer kept for a server now. */
const serverAnswer = (origin, env) => latestAnswer({ kind: 'server', origin }, Date.now(), env);

/** Waits until `condition()` holds, at most `ms`. */
async function until(condition, ms) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}

/** The environment of a child: this one with `changes`, where undefined removes a variable. */
function childEnv(changes) {
  const env = { ...process.env, ...changes };
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name];
  return env;
}

/** Node.js with `args` in a process of its own; its exit code, stdout and stderr. Killed after `timeoutMs`. */
function runNode(args, { env = {}, cwd = CLI_DIR, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: childEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

/** A module script in a process of its own. */
const runScript = (script, options) => runNode(['--input-type=module', '-e', script], options);

/** The changes for a CLI process: no CI variable, no opt-out, this settings folder. */
function cliEnv(configDir) {
  const unset = [...CI_VARIABLES, 'NO_UPDATE_NOTIFIER', 'FOLIWAKE_NO_UPDATE_CHECK', 'FOLIWAKE_CONTENT_TYPE'];
  return { ...Object.fromEntries(unset.map((name) => [name, undefined])), FOLIWAKE_CONFIG_DIR: configDir };
}

/** `foliwake <argv>` with stdout and stderr taken for terminals of 100 columns (the notices need them), in `cwd`. */
function runCli(argv, { configDir, cwd }) {
  const script = `
    for (const stream of [process.stdout, process.stderr]) {
      Object.assign(stream, { isTTY: true, columns: 100, rows: 40, getWindowSize: () => [100, 40] });
      stream.hasColors = () => false;
    }
    const { main } = await import(${moduleUrl('main.js')});
    process.exitCode = await main(${JSON.stringify(argv)});
  `;
  return runScript(script, { env: cliEnv(configDir), cwd, timeoutMs: 30_000 });
}

let root;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-update-process-'));
});
after(() => rm(root, { recursive: true, force: true }));

let round = 0;
/** The slots of now and of the next day: claimed in advance, a test that crosses midnight claims nothing new. */
const slotsAround = () => [slotOf(Date.now()), slotOf(Date.now() + CHECK_INTERVAL_MS)];

/** A server's attempt files for now and the next day, all with `content`. */
async function writeAttempts(check, configDir, content) {
  for (const slot of slotsAround()) {
    const file = attemptFile(check, slot, { FOLIWAKE_CONFIG_DIR: configDir });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ ...content, slot }));
  }
}

/** A settings folder of its own whose npm check is claimed (no command asks the registry), and a work folder. */
async function freshFolders() {
  round += 1;
  const configDir = path.join(root, `config-${round}`);
  const cwd = path.join(root, `work-${round}`);
  await mkdir(cwd, { recursive: true });
  await writeAttempts({ kind: 'npm' }, configDir, { claimedAt: Date.now() });
  return { configDir, cwd };
}

describe('update checks: the GET', () => {
  test('sends only the address and an Accept header, and reads a 200 answer', async () => {
    const stub = await stubOrigin((req, res) => res.end('{"api":1}'));
    try {
      const body = await getText(`${stub.origin}/api/version`, { timeoutMs: 5000, accept: 'application/json' });
      assert.equal(body, '{"api":1}');
      const { headers } = stub.requests[0];
      assert.equal(headers.accept, 'application/json');
      for (const name of ['user-agent', 'cookie', 'authorization']) assert.equal(headers[name], undefined, name);
      assert.ok(await until(() => stub.sockets.size === 0, 2000), 'the connection is closed after the answer');
    } finally {
      await stub.close();
    }
  });

  test('a 503 that never ends: null at once, and the connection is closed', async () => {
    const stub = await stubOrigin((req, res) => {
      res.writeHead(503);
      endless(res);
    });
    try {
      const started = Date.now();
      const body = await getText(`${stub.origin}/api/version`, { timeoutMs: 10_000, accept: 'application/json' });
      assert.equal(body, null);
      assert.ok(Date.now() - started < 2000, 'not left to the deadline');
      assert.ok(await until(() => stub.sockets.size === 0, 2000), 'the error answer is not read on');
    } finally {
      await stub.close();
    }
  });

  test('a 200 that never ends: null at the deadline, and the connection is closed', async () => {
    const stub = await stubOrigin((req, res) => {
      res.writeHead(200);
      endless(res);
    });
    try {
      const started = Date.now();
      assert.equal(await getText(`${stub.origin}/x`, { timeoutMs: 300, accept: 'application/json' }), null);
      assert.ok(Date.now() - started < 3000);
      assert.ok(await until(() => stub.sockets.size === 0, 2000));
    } finally {
      await stub.close();
    }
  });

  test('a body over the limit and an answer cut off are null', async () => {
    const big = 'x'.repeat(MAX_BODY_BYTES + 1);
    const stub = await stubOrigin((req, res) => {
      if (req.url === '/big') return res.end(big);
      res.writeHead(200, { 'content-length': '100' });
      res.write('{"api":');
      setTimeout(() => res.destroy(), 50);
    });
    try {
      const options = { timeoutMs: 5000, accept: 'application/json' };
      assert.equal(await getText(`${stub.origin}/big`, options), null);
      assert.equal(await getText(`${stub.origin}/cut`, options), null);
    } finally {
      await stub.close();
    }
  });
});

describe('update checks: the worker process', () => {
  test('the packaged worker asks the server and keeps its answer', async () => {
    const files = JSON.parse(readFileSync(path.join(CLI_DIR, 'package.json'), 'utf8')).files;
    assert.ok(files.includes('dist/'), 'dist/ is published');
    const workerFile = path.join(DIST, 'update', 'check-worker.js');
    assert.ok(existsSync(workerFile));
    const stub = await stubOrigin((req, res) => res.end('{"api":3}'));
    const { configDir } = await freshFolders();
    try {
      const env = { FOLIWAKE_CONFIG_DIR: configDir };
      const slot = String(slotOf(Date.now()));
      const { code } = await runNode([workerFile, 'server', slot, stub.origin], { env, timeoutMs: 10_000 });
      assert.equal(code, 0);
      assert.deepEqual(
        stub.requests.map(({ path }) => path),
        ['/api/version'],
      );
      assert.equal(serverAnswer(stub.origin, env).value, 3);
    } finally {
      await stub.close();
    }
  });
});

describe('update checks: commands running at once', () => {
  const claimScript = (origin, startAt) => `
    const { claimCheck } = await import(${moduleUrl('update/check-cache.js')});
    while (Date.now() < ${startAt}) {}
    const npm = claimCheck({ kind: 'npm' }, Date.now) !== null;
    const server = claimCheck({ kind: 'server', origin: ${JSON.stringify(origin)} }, Date.now) !== null;
    process.stdout.write(JSON.stringify({ npm, server }));
  `;

  test('each check is claimed by one process only', async () => {
    const configDir = path.join(root, 'claims');
    const env = { FOLIWAKE_CONFIG_DIR: configDir };
    const startAt = Date.now() + 1500;
    const runs = await Promise.all(
      Array.from({ length: 6 }, () => runScript(claimScript('https://a.example', startAt), { env })),
    );
    const claims = runs.map(({ stdout }) => JSON.parse(stdout));
    assert.equal(claims.filter(({ npm }) => npm).length, 1);
    assert.equal(claims.filter(({ server }) => server).length, 1);
  });

  test('workers answering at once keep every answer', async () => {
    const configDir = path.join(root, 'answers');
    const env = { FOLIWAKE_CONFIG_DIR: configDir };
    const startAt = Date.now() + 1500;
    const record = (check, value) => `
      const { recordOutcome } = await import(${moduleUrl('update/check-cache.js')});
      while (Date.now() < ${startAt}) {}
      const check = ${JSON.stringify(check)};
      const slot = ${slotOf(startAt)};
      for (let i = 0; i < 20; i++) recordOutcome(check, slot, { value: ${JSON.stringify(value)} }, Date.now());
    `;
    const checks = [
      [{ kind: 'npm' }, '0.17.0'],
      [{ kind: 'server', origin: 'https://a.example' }, 1],
      [{ kind: 'server', origin: 'https://b.example' }, 2],
    ];
    await Promise.all(checks.map(([check, value]) => runScript(record(check, value), { env })));
    assert.deepEqual(
      checks.map(([check]) => latestAnswer(check, Date.now(), env)?.value),
      ['0.17.0', 1, 2],
    );
  });
});

describe('update notices: the lines at exit', () => {
  const exitScript = (ending) => `
    const { showAtExit } = await import(${moduleUrl('update/notices.js')});
    showAtExit(() => ['first notice', 'second notice']);
    ${ending}
  `;

  test('written at a normal end and at process.exit, the exit code kept', async () => {
    const normal = await runScript(exitScript(''));
    assert.deepEqual([normal.code, normal.stderr], [0, 'first notice\nsecond notice\n']);
    const failed = await runScript(exitScript('process.exit(3);'));
    assert.deepEqual([failed.code, failed.stderr], [3, 'first notice\nsecond notice\n']);
  });

  test('a notice that fails changes nothing', async () => {
    const script = `
      const { showAtExit } = await import(${moduleUrl('update/notices.js')});
      showAtExit(() => { throw new Error('no notice'); });
      process.exitCode = 4;
    `;
    const { code, stderr } = await runScript(script);
    assert.deepEqual([code, stderr], [4, '']);
  });
});

describe('update notices: only servers a request was sent to', () => {
  test('an asset command refused before sign-in sends nothing, not even GET /api/version', async () => {
    const stub = await stubOrigin((req, res) => res.end('{"api":1}'));
    const { configDir, cwd } = await freshFolders();
    try {
      const { code, stderr } = await runCli(['asset', 'status', '.', '--server', stub.origin, '--site', 's1'], {
        configDir,
        cwd,
      });
      assert.equal(code, 2, stderr);
      assert.match(stderr, /not signed in/);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      assert.deepEqual(stub.requests, []);
      const server = { kind: 'server', origin: stub.origin };
      const env = { FOLIWAKE_CONFIG_DIR: configDir };
      const claimed = slotsAround().some((slot) => existsSync(attemptFile(server, slot, env)));
      assert.equal(claimed, false, 'no check was claimed');
    } finally {
      await stub.close();
    }
  });

  test('a caller names its server when a request is sent, not when it is made or refuses a call', async () => {
    const stub = await stubOrigin((req, res) => res.end('{"api":1}'));
    const { configDir, cwd } = await freshFolders();
    try {
      const script = `
        for (const stream of [process.stdout, process.stderr]) stream.isTTY = true;
        const { startUpdateNotices } = await import(${moduleUrl('update/notices.js')});
        const { createRemoteCaller } = await import(${moduleUrl('remote/remote-caller.js')});
        const { attemptFile, slotOf } = await import(${moduleUrl('update/check-cache.js')});
        const { existsSync } = await import('node:fs');
        const server = { kind: 'server', origin: ${JSON.stringify(stub.origin)} };
        const claimed = () => existsSync(attemptFile(server, slotOf(Date.now())));
        startUpdateNotices(['login']);
        const caller = createRemoteCaller({ origin: ${JSON.stringify(stub.origin)}, token: null });
        const made = claimed();
        await caller.noSuchProcedure().catch(() => {});
        const refused = claimed();
        // An input that cannot be written as JSON fails before any request is sent.
        await caller.sites.status({ site: 1n }).catch(() => {});
        const unbuilt = claimed();
        await caller.whoami().catch(() => {});
        process.stdout.write(JSON.stringify({ made, refused, unbuilt, sent: claimed() }));
      `;
      const { stdout } = await runScript(script, { env: cliEnv(configDir), cwd });
      assert.deepEqual(JSON.parse(stdout.split('\n')[0]), { made: false, refused: false, unbuilt: false, sent: true });
      const env = { FOLIWAKE_CONFIG_DIR: configDir };
      assert.ok(await until(() => serverAnswer(stub.origin, env)?.answeredAt, 5000));
    } finally {
      await stub.close();
    }
  });

  test('a core command that sends a request: its server is checked in the background', async () => {
    const stub = await stubOrigin((req, res) => {
      if (req.url === '/api/version') return res.end('{"api":1}');
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const { configDir, cwd } = await freshFolders();
    try {
      await runCli(['whoami', '--server', stub.origin], { configDir, cwd });
      const asked = () => stub.requests.some(({ path }) => path === '/api/version');
      assert.ok(await until(asked, 5000), 'the worker asked GET /api/version');
      const env = { FOLIWAKE_CONFIG_DIR: configDir };
      assert.ok(await until(() => serverAnswer(stub.origin, env)?.value === 1, 5000));
    } finally {
      await stub.close();
    }
  });

  test("a kept mismatch is written at exit, and the command's exit code stays", async () => {
    const stub = await stubOrigin((req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{}');
    });
    const { configDir, cwd } = await freshFolders();
    try {
      const content = { origin: stub.origin, answeredAt: Date.now(), value: 2 };
      await writeAttempts({ kind: 'server', origin: stub.origin }, configDir, content);
      const quiet = await runCli(['whoami', '--server', stub.origin, '--json'], { configDir, cwd });
      const shown = await runCli(['whoami', '--server', stub.origin], { configDir, cwd });
      assert.doesNotMatch(quiet.stderr, /speaks core API/);
      assert.match(shown.stderr, new RegExp(`${stub.origin} speaks core API 2, .*: update the CLI`));
      assert.notEqual(shown.code, 0);
      assert.equal(shown.code, quiet.code);
    } finally {
      await stub.close();
    }
  });
});

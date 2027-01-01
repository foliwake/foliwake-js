// `foliwake dev` without the engine on this computer: the engine's own `dev` in a throwaway container of the
// Foliwake image (packages/cli/src/dev/container.ts). The image is chosen from the Docker instances (a fake
// engine, helpers/fake-docker.js); the command line goes to a stand-in `docker` (fixtures/fake-docker-bin).
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  devImage,
  dockerRunArgs,
  engineDevArgs,
  mountPoint,
  runDevInContainer,
} from '../packages/cli/dist/dev/container.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FakeDocker, fakeContext } from './helpers/fake-docker.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));

const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));
function context(options) {
  const made = fakeContext(options);
  cleanups.push(made.remove);
  return made;
}

/** A server container of instance `project`, reached at `origin`, running image `image`. */
function addServer(docker, project, origin, image) {
  docker.images[image] = `sha256:${project}`;
  const env = [`FOLIWAKE_PUBLIC_ORIGIN=${origin}`];
  docker.addContainer({ project, image, env, ports: [{ port: 8080 }] });
}

async function linkedFolder(root, server) {
  const folder = path.join(root, 'linked');
  await mkdir(path.join(folder, '.foliwake'), { recursive: true });
  const link = { server, site: 'my-site', org: 'default' };
  await writeFile(path.join(folder, '.foliwake', 'connection.json'), JSON.stringify(link));
  return folder;
}

const request = (fields = {}) => ({
  port: undefined,
  watch: undefined,
  polling: undefined,
  content: undefined,
  config: undefined,
  site: undefined,
  image: undefined,
  ...fields,
});

describe('the image dev runs in', () => {
  test('--image wins; else the instance the folder is linked to; else the only one; else the default', async () => {
    const docker = new FakeDocker();
    const made = context({ docker });
    const folder = await linkedFolder(made.dir, 'http://localhost:8081/');
    assert.deepEqual(await devImage(made.ctx, 'my/image:1', folder), { image: 'my/image:1', from: '--image' });
    const none = await devImage(made.ctx, undefined, folder);
    assert.equal(none.image, 'ghcr.io/foliwake/foliwake:main');
    addServer(docker, 'blog', 'http://localhost:8080', 'ghcr.io/foliwake/foliwake:sha-1');
    const only = await devImage(made.ctx, undefined, made.dir);
    assert.deepEqual(only, { image: 'sha256:blog', from: 'the image of instance blog' });
    addServer(docker, 'staging', 'http://localhost:8081', 'ghcr.io/foliwake/foliwake:sha-2');
    assert.equal((await devImage(made.ctx, undefined, made.dir)).image, 'ghcr.io/foliwake/foliwake:main');
    assert.equal((await devImage(made.ctx, undefined, folder)).image, 'sha256:staging');
  });
});

describe('the docker command line', () => {
  test('the folder at the same path, the port on loopback only, no environment of this process', () => {
    const run = { cwd: '/home/me/site', mount: '/home/me/site', port: 3001, image: 'img', tty: false, name: 'n' };
    const args = dockerRunArgs({ ...run, user: '501:20' }, ['dev', '--port', '3001']);
    assert.deepEqual(args.slice(0, 4), ['run', '--rm', '-i', '--name']);
    assert.ok(args.includes('type=bind,source=/home/me/site,target=/home/me/site'));
    assert.equal(args[args.indexOf('--workdir') + 1], '/home/me/site');
    assert.equal(args[args.indexOf('-p') + 1], '127.0.0.1:3001:3001');
    const env = args.flatMap((arg, i) => (args[i - 1] === '-e' ? [arg] : []));
    assert.deepEqual(env, ['FOLIWAKE_DEV_LISTEN_HOST=0.0.0.0', 'FOLIWAKE_CONFIG=', 'HOME=/tmp', 'SHELL=/bin/sh']);
    assert.ok(!args.includes('--env-file') && !args.includes('--network'), 'nothing of this process is passed');
    assert.equal(args[args.indexOf('--user') + 1], '501:20');
    assert.ok(args.includes('--read-only') && args.includes('no-new-privileges:true'));
    assert.deepEqual(args.slice(-4), ['img', 'dev', '--port', '3001']);
    const windows = dockerRunArgs({ ...run, user: null, tty: true }, []);
    assert.ok(!windows.includes('--user'));
    assert.deepEqual(windows.slice(2, 4), ['-i', '-t']);
    assert.equal(mountPoint('C:\\site', 'win32'), '/site');
    assert.equal(mountPoint('/home/me/site', 'linux'), '/home/me/site');
  });

  test("the engine's dev: the same port, the local flags as given", () => {
    assert.deepEqual(engineDevArgs(request(), 3000), ['dev', '--port', '3000']);
    const all = request({ watch: true, polling: false, config: 'a.json', site: 's', content: 'content' });
    assert.deepEqual(engineDevArgs(all, 3005), [
      'dev',
      '--port',
      '3005',
      '--watch',
      '--no-watch-polling',
      '--config',
      'a.json',
      '--site',
      's',
      '--content',
      'content',
    ]);
  });

  test('refused before anything starts: port 0, a taken port, an engine that does not answer', async () => {
    const made = context({ busy: [3000] });
    await assert.rejects(runDevInContainer(made.ctx, request({ port: 0 }), made.dir), /--port 0 does not apply/);
    await assert.rejects(runDevInContainer(made.ctx, request(), made.dir), /Port 3000 is already in use/);
    const down = context({ docker: new FakeDocker({ server: false }) });
    await assert.rejects(runDevInContainer(down.ctx, request(), down.dir), /engine does not answer/);
    assert.ok(!down.docker.calls.some((call) => call.attached), 'nothing ran');
  });

  test('runs attached in a container of the chosen image and returns its exit code', async () => {
    const docker = new FakeDocker();
    addServer(docker, 'blog', 'http://localhost:8080', 'ghcr.io/foliwake/foliwake:sha-1');
    const made = context({ docker });
    assert.equal(await runDevInContainer(made.ctx, request({ watch: true }), made.dir), 0);
    const [run] = docker.calls.filter((call) => call.attached);
    assert.equal(run.args[0], 'run');
    assert.deepEqual(run.args.slice(-5), ['sha256:blog', 'dev', '--port', '3000', '--watch']);
    assert.match(made.err.join('\n'), /serves dev in Docker: sha256:blog \(the image of instance blog\)/);
  });
});

describe('foliwake dev without the engine', () => {
  let home;
  let log;
  before(async () => {
    home = await cliHome();
    log = path.join(home.root, 'docker-calls.jsonl');
  });
  after(() => home.cleanup());
  const dev = (args, env = {}) => {
    const fake = { PATH: `${FAKE_BIN}${path.delimiter}${process.env.PATH}`, FAKE_DOCKER_LOG: log };
    return runCli(['dev', ...args], { env: { ...home.env, ...fake, ...env }, cwd: home.cwd });
  };
  const lastRun = async () => JSON.parse((await readFile(log, 'utf8')).trim().split('\n').at(-1));

  test('runs the engine in Docker with the local flags; the default image without an instance', async () => {
    const flags = ['--port', '3107', '--watch', '--watch-polling', '--site', 'a', '--config', 'x.json'];
    const run = await dev(flags);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /fake dev: started and stopped/);
    const args = await lastRun();
    assert.equal(args[args.indexOf('-p') + 1], '127.0.0.1:3107:3107');
    const engine = ['dev', '--port', '3107', '--watch', '--watch-polling', '--config', 'x.json', '--site', 'a'];
    assert.deepEqual(args.slice(-engine.length - 1), ['ghcr.io/foliwake/foliwake:main', ...engine]);
  });

  test('a project that names its drafts folder: said that Docker sees this folder only', async () => {
    const file = path.join(home.cwd, 'drafts.json');
    await writeFile(file, JSON.stringify({ version: 1, sites: [{ draftPicturesDir: '../drafts' }] }));
    const run = await dev(['--port', '3110', '--config', file]);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /Docker sees this folder only: drafts outside of it are not shown/);
    assert.doesNotMatch((await dev(['--port', '3110'])).stderr, /draft/);
  });

  test("--image names the image; the engine's exit code is the command's", async () => {
    const run = await dev(['--image', 'foliwake:local', '--port', '3108'], { FAKE_DOCKER_RUN_EXIT: '2' });
    assert.equal(run.code, 2);
    assert.ok((await lastRun()).includes('foliwake:local'));
  });

  test('refusals: --image with --remote, an engine that does not answer, no docker command', async () => {
    const remote = await dev(['--remote', '--image', 'x']);
    assert.equal(remote.code, 2);
    assert.match(remote.stderr, /--image applies to local mode/);
    const down = await dev(['--port', '3109'], { FAKE_DOCKER_DOWN: '1' });
    assert.equal(down.code, 2);
    assert.match(down.stderr, /The Docker engine does not answer/);
    const missing = await runCli(['dev'], { env: { ...home.env, PATH: home.root }, cwd: home.cwd });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /The `docker` command was not found/);
  });
});

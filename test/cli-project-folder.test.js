// Where a command goes from a project folder (foliwake.config.json) that is not linked to a site: `page check` works
// on the project, with the engine in Docker; a command for a site of a server refuses to pick one. Every command that
// goes to a server says which server and which site. Docker is a stand-in (fixtures/fake-docker-bin).
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));
const IMAGE = 'ghcr.io/foliwake/foliwake:main';
const PAGES = { pages: 1, errors: 0, warnings: 0, provisional: false, diagnostics: [] };
const CONTENT = { id: 'content', plugin: 'local-markdown', owns: ['/'], settings: { root: './content' } };

describe('a project folder, signed in to a server with one other site', () => {
  let fake;
  let home;
  let env;
  let log;
  before(async () => {
    const handlers = {
      'sites.list': () => answers.sitesList,
      'sites.status': () => answers.siteStatus,
      'content.validate': () => PAGES,
    };
    fake = await startFakeCoreServer({ handlers });
    home = await cliHome();
    log = path.join(home.root, 'docker-calls.jsonl');
    await signIn();
    const PATH = `${FAKE_BIN}${path.delimiter}${process.env.PATH}`;
    env = { ...home.env, PATH, FAKE_DOCKER_LOG: log };
  });
  after(async () => {
    await fake?.close();
    await home?.cleanup();
  });

  /** The sign-in `login --insecure-storage` leaves on this computer. */
  async function signIn() {
    const dir = home.env.FOLIWAKE_CONFIG_DIR;
    await mkdir(dir, { recursive: true });
    const profiles = { default: fake.origin, servers: { [fake.origin]: { origin: fake.origin } } };
    await writeFile(path.join(dir, 'servers.json'), JSON.stringify(profiles));
    await writeFile(path.join(dir, 'credentials.json'), JSON.stringify({ [fake.origin]: FAKE_TOKEN }), { mode: 0o600 });
  }

  async function project(name, sources = [CONTENT]) {
    const cwd = path.join(home.root, name);
    await mkdir(path.join(cwd, 'content'), { recursive: true });
    const config = { version: 1, sites: [{ id: name, code: { root: '.' }, sources }] };
    await writeFile(path.join(cwd, 'foliwake.config.json'), JSON.stringify(config));
    return cwd;
  }

  async function link(cwd) {
    await mkdir(path.join(cwd, '.foliwake'), { recursive: true });
    const connection = { server: fake.origin, site: 'my-site', org: 'acme-org' };
    await writeFile(path.join(cwd, '.foliwake', 'connection.json'), JSON.stringify(connection));
  }

  const dockerRuns = async () => {
    const text = await readFile(log, 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const validations = () => fake.rpcCalls('content.validate').length;
  const plain = (text) => text.replace(/\s*›\s*/g, ' ').replace(/\s+/g, ' ');

  test('page check checks the project with the engine in Docker, never the site on the server', async () => {
    const cwd = await project('local');
    const before = validations();
    const run = await runCli(['page', 'check', '--site', 'local', '--json'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(validations(), before, 'nothing was asked of the server');
    const args = (await dockerRuns()).at(-1);
    assert.deepEqual(args.slice(-6), [IMAGE, 'page', 'check', '--site', 'local', '--json']);
    const mount = args[args.indexOf('--mount') + 1];
    assert.match(mount, /^type=bind,source=(.*),target=\1$/);
    assert.ok(mount.includes(`${path.sep}local,`), mount);
    assert.equal(args[args.indexOf('--network') + 1], 'none');
    assert.ok(!args.includes('-p'), 'no port');
    assert.match(run.stderr, /Checking this project \(foliwake\.config\.json\) with the Foliwake engine in Docker/);
  });

  test("the engine's exit code is the command's", async () => {
    const cwd = await project('broken');
    const run = await runCli(['page', 'check'], { env: { ...env, FAKE_DOCKER_RUN_EXIT: '1' }, cwd });
    assert.equal(run.code, 1);
  });

  test('without Docker the check fails and says what to do; the server is not used instead', async () => {
    const cwd = await project('nodocker');
    const before = validations();
    const down = await runCli(['page', 'check'], { env: { ...env, FAKE_DOCKER_DOWN: '1' }, cwd });
    assert.equal(down.code, 2);
    assert.match(down.stderr, /The Docker engine does not answer/);
    assert.match(plain(down.stderr), /pages of a site on a server: add --server/);
    const missing = await runCli(['page', 'check'], { env: { ...home.env, PATH: home.root }, cwd });
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /`docker` command was not found/);
    assert.equal(validations(), before);
  });

  test('a content folder the container would not see is refused, not left out of the check', async () => {
    const outside = { ...CONTENT, id: 'notes', owns: ['/n'], settings: { root: '../notes' } };
    const absent = { ...CONTENT, id: 'gone', owns: ['/g'], settings: { root: './gone' } };
    const cwd = await project('partial', [CONTENT, outside, absent]);
    const before = (await dockerRuns()).length;
    const run = await runCli(['page', 'check'], { env, cwd });
    assert.equal(run.code, 2);
    assert.match(run.stderr, /source notes reads \.\.\/notes, outside this folder/);
    assert.match(run.stderr, /source gone reads \.\/gone, which does not exist/);
    assert.equal((await dockerRuns()).length, before);
  });

  test('--server, FOLIWAKE_SERVER or a link: the pages on the server, and the output says which', async () => {
    const cwd = await project('remote');
    const flag = await runCli(['page', 'check', '--server', fake.origin], { env, cwd });
    assert.equal(flag.code, 0, flag.stderr);
    assert.match(flag.stdout, /1 page\(s\) checked/);
    assert.ok(flag.stderr.includes(`Site my-site (the only one there) on ${fake.origin} (--server)`), flag.stderr);
    const named = { ...env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const variable = await runCli(['page', 'check', '--site', 'my-site', '--json'], { env: named, cwd });
    assert.deepEqual(variable.json, PAGES);
    assert.ok(variable.stderr.includes(`Site my-site (--site) on ${fake.origin} (FOLIWAKE_SERVER)`), variable.stderr);
    await link(cwd);
    const linked = await runCli(['page', 'check'], { env, cwd });
    assert.equal(linked.code, 0, linked.stderr);
    assert.ok(linked.stderr.includes(`Site my-site on ${fake.origin} (this folder's link)`), linked.stderr);
    assert.match(plain(linked.stderr), /as they were last sent.*foliwake preview/);
  });

  test('a command for a site refuses to act on a site the project is not linked to', async () => {
    const cwd = await project('unlinked');
    const before = fake.rpcCalls('sites.status').length;
    const unpublish = ['page', 'unpublish', 'home', '--latest-live'];
    for (const args of [['site', 'status'], unpublish, ['site', 'status', '--site', 'x']]) {
      const run = await runCli(args, { env, cwd });
      assert.equal(run.code, 2, `${args.join(' ')}: ${run.stdout}`);
      const said = plain(run.stderr);
      assert.match(said, /foliwake\.config\.json.* not linked to a site/);
      assert.match(said, /foliwake connect/);
      assert.ok(said.includes(`--server ${fake.origin}`), said);
    }
    assert.equal(fake.rpcCalls('sites.status').length, before);
  });

  test('outside a project folder nothing changes, except that the server and the site are named', async () => {
    const run = await runCli(['site', 'status'], { env, cwd: home.root });
    assert.equal(run.code, 0, run.stderr);
    const line = `Site my-site (the only one there) on ${fake.origin} (the server of your last sign-in)`;
    assert.ok(run.stderr.includes(line), run.stderr);
  });

  test('a command for the whole server works in a project folder and names the server', async () => {
    const cwd = await project('whole');
    const run = await runCli(['site', 'list'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /my-site/);
    assert.ok(run.stderr.includes(`Server ${fake.origin} (the server of your last sign-in)`), run.stderr);
  });
});

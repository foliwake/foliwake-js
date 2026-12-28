// Where a command goes from a project folder (foliwake.config.json) that is not linked to a site: `page check` works
// on the project, with the engine in Docker; a command for a site of a server refuses to pick one. Every command that
// goes to a server says which server and which site. Docker is a stand-in (fixtures/fake-docker-bin).
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const FAKE_BIN = fileURLToPath(new URL('./fixtures/fake-docker-bin', import.meta.url));
const IMAGE = 'ghcr.io/foliwake/foliwake:main';
const PAGES = { pages: 1, errors: 0, warnings: 0, provisional: false, diagnostics: [] };
const DIAGNOSTIC = {
  code: 'CONTENT_FRONT_MATTER_MISSING',
  severity: 'error',
  file: 'content/bad.md',
  line: 1,
  column: 1,
  component: null,
  field: null,
  message: 'The file has no front matter.',
  fix: null,
};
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
  /** The environment of a stand-in Docker that prints `answer` as the engine would. */
  const answering = (answer, exit = 0) => ({
    ...env,
    FAKE_DOCKER_RUN_OUTPUT: typeof answer === 'string' ? answer : `${JSON.stringify(answer, null, 2)}\n`,
    FAKE_DOCKER_RUN_EXIT: String(exit),
  });
  const validations = () => fake.rpcCalls('content.validate').length;
  const plain = (text) => text.replace(/\s*›\s*/g, ' ').replace(/\s+/g, ' ');

  test('page check checks the project with the engine in Docker, never the site on the server', async () => {
    const cwd = await project('local');
    const before = validations();
    const run = await runCli(['page', 'check', '--site', 'local', '--json'], { env: answering(PAGES), cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(run.json, PAGES);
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

  test('--json: one object on stdout, whatever happens', async () => {
    const cwd = await project('json');
    const check = (extra) => runCli(['page', 'check', '--json'], { env: extra, cwd });
    const broken = { ...PAGES, errors: 1, diagnostics: [DIAGNOSTIC] };
    const errors = await check(answering(broken, 1));
    assert.deepEqual([errors.code, errors.json], [1, broken]);
    const refusal = { error: { code: 'CONFIG_UNTRUSTED', message: 'not trusted' } };
    const refused = await check(answering(refusal, 1));
    assert.deepEqual([refused.code, refused.json], [1, refusal]);

    const notStarted = await check(answering('', 125));
    const cut = await check(answering('{"pages": 1', 0));
    const silent = await check(answering('', 0));
    const down = await check({ ...env, FAKE_DOCKER_DOWN: '1' });
    const error = { code: 'CONFIG_UNTRUSTED', message: 'not trusted' };
    // Every form of an unusable answer: cli-engine-answer.test.js. Here: that the command takes none for a check.
    const unusable = [
      [[], 0],
      [{ error }, 0],
      [broken, 0],
      [{ ...PAGES, error }, 0],
      [{ ...PAGES, diagnostics: [null] }, 0],
      [{ error }, 42],
    ];
    const answers = [];
    for (const [answer, exit] of unusable) answers.push([await check(answering(answer, exit)), 1]);
    for (const [run, code] of [[notStarted, 1], [cut, 1], [silent, 1], [down, 2], ...answers]) {
      assert.equal(run.code, code, run.stdout);
      assert.equal(run.json.error.code, 'PROJECT_NOT_CHECKED', run.stdout);
      assert.ok(run.stderr.includes(run.json.error.message), run.stderr);
    }
    assert.match(notStarted.json.error.message, /did not run: Docker ended with exit code 125/);
    const unnamed = await check(answering({ error: { message: 'failed for a reason' } }, 1));
    assert.match(unnamed.json.error.message, /failed for a reason/, 'what it said is not lost');
  });

  test("Docker's own message is printed once, the engine's stderr is passed on", async () => {
    const cwd = await project('once');
    const said = 'Unable to find image: pull access denied';
    const check = (extra) => runCli(['page', 'check', '--json'], { env: extra, cwd });
    const failed = await check({ ...answering('', 125), FAKE_DOCKER_RUN_STDERR: `${said}\n` });
    assert.equal(failed.stderr.split(said).length, 2, failed.stderr);
    assert.ok(failed.json.error.message.includes(said));
    const fine = await check({ ...answering(PAGES), FAKE_DOCKER_RUN_STDERR: 'Configuration: here\n' });
    assert.equal(fine.stderr.split('Configuration: here').length, 2, fine.stderr);
  });

  test('a Docker that cannot run the engine is no finished check', async () => {
    const cwd = await project('no-image');
    const run = await runCli(['page', 'check'], { env: answering('', 125), cwd });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /The check did not run: Docker ended with exit code 125/);
  });

  test('an image that is not on the engine: the download is said on stderr, the answer alone on stdout', async () => {
    const cwd = await project('download');
    const env = { ...answering(PAGES), FAKE_DOCKER_NO_IMAGE: '1' };
    const fine = await runCli(['page', 'check', '--json'], { env, cwd });
    assert.equal(fine.code, 0, fine.stderr);
    assert.match(fine.stderr, /^Downloading (\S+) …\nDownloaded \1\.$/m);
    assert.ok(fine.json, fine.stdout);
    const denied = await runCli(['page', 'check', '--json'], {
      env: { ...env, FAKE_DOCKER_PULL_STDERR: 'denied' },
      cwd,
    });
    assert.equal(denied.code, 1);
    assert.match(denied.json.error.message, /^Could not pull .*docker login ghcr\.io/);
  });

  const runsOf = async (run) => {
    const before = (await dockerRuns()).length;
    const result = await run();
    return { result, started: (await dockerRuns()).length > before };
  };

  test('a site without an id is the engine\'s "site": its folders are checked under that name', async () => {
    const cwd = await project('unnamed');
    const sites = [{ code: { root: '.' }, sources: [{ ...CONTENT, settings: { root: './gone' } }] }];
    await writeFile(path.join(cwd, 'foliwake.config.json'), JSON.stringify({ version: 1, sites }));
    const { result, started } = await runsOf(() => runCli(['page', 'check', '--site', 'site'], { env, cwd }));
    assert.equal(result.code, 2);
    assert.match(result.stderr, /reads \.\/gone, which does not exist/);
    assert.equal(started, false);
    const other = await runCli(['page', 'check', '--site', 'else'], { env, cwd });
    assert.equal(other.code, 2);
    assert.match(other.stderr, /has no site else; it has: site/);
  });

  test('--input names the site that is checked, whatever --site says', async () => {
    const cwd = await project('two');
    const gone = { ...CONTENT, settings: { root: './gone' } };
    const sites = [
      { id: 'good', code: { root: '.' }, sources: [CONTENT] },
      { id: 'bad', code: { root: '.' }, sources: [gone] },
    ];
    await writeFile(path.join(cwd, 'foliwake.config.json'), JSON.stringify({ version: 1, sites }));
    const check = (site, input) => {
      const raw = JSON.stringify({ site: input, input: { kind: 'workspace' } });
      return runsOf(() => runCli(['page', 'check', '--site', site, '--input', raw], { env, cwd }));
    };
    const escaping = await check('good', 'bad');
    assert.equal(escaping.result.code, 2);
    assert.equal(escaping.started, false);
    const fine = await check('bad', 'good');
    assert.equal(fine.result.code, 0, fine.result.stderr);
    assert.equal(fine.started, true);
    const none = await runsOf(() => runCli(['page', 'check'], { env, cwd }));
    assert.match(none.result.stderr, /has the sites good, bad: choose one with --site/);
    const broken = await runsOf(() => runCli(['page', 'check', '--input', '{'], { env, cwd }));
    assert.equal(broken.result.code, 2);
    assert.equal(broken.started, false);
  });

  test('folders are resolved by the file system: what does not end at its own path inside is refused', async () => {
    const outside = path.join(home.root, 'outside');
    await mkdir(path.join(outside, 'subdir'), { recursive: true });
    await mkdir(path.join(outside, 'content'));
    const pages = { ...CONTENT, settings: { root: './pages' } };
    const cases = {
      leaving: [(cwd) => symlink(outside, path.join(cwd, 'pages')), /a symbolic link leads outside this folder/],
      bridge: [
        async (cwd) => {
          await symlink(path.join(outside, 'subdir'), path.join(cwd, 'bridge'));
          await symlink('bridge/../content', path.join(cwd, 'pages'));
        },
        /a symbolic link leads outside this folder/,
      ],
      nowhere: [(cwd) => symlink('missing/../content', path.join(cwd, 'pages')), /which does not exist/],
      around: [
        async (cwd) => {
          await symlink(path.join(cwd, 'content'), path.join(outside, 'back'));
          await symlink(path.join(outside, 'back'), path.join(cwd, 'pages'));
        },
        /whose real path is content: name that one/,
      ],
      inside: [(cwd) => symlink('content', path.join(cwd, 'pages')), /whose real path is content: name that one/],
      loop: [(cwd) => symlink('pages', path.join(cwd, 'pages')), /which cannot be read \(ELOOP\)/],
      file: [(cwd) => writeFile(path.join(cwd, 'pages'), 'x'), /which is not a folder/],
    };
    for (const [name, [make, said]] of Object.entries(cases)) {
      const cwd = await project(`link-${name}`, [pages]);
      await make(cwd);
      const { result, started } = await runsOf(() => runCli(['page', 'check', '--json'], { env, cwd }));
      assert.equal(result.code, 2, `${name}: ${result.stderr}`);
      assert.equal(result.json.error.code, 'PROJECT_NOT_CHECKED', name);
      assert.match(result.json.error.message, said, name);
      assert.equal(started, false, name);
    }
  });

  const asRoot = process.getuid?.() === 0;
  test('a folder this computer may not open is refused like the others', { skip: asRoot }, async () => {
    const cwd = await project('closed', [{ ...CONTENT, settings: { root: './locked/pages' } }]);
    const locked = path.join(cwd, 'locked');
    const pages = path.join(locked, 'pages');
    await mkdir(pages, { recursive: true });
    const closed = [
      [locked, 0o000],
      [pages, 0o000],
      [pages, 0o400], // its names can be listed, its files not opened
      [pages, 0o100], // its files could be opened, its names not listed
    ];
    for (const [folder, mode] of closed) {
      await chmod(folder, mode);
      try {
        const { result, started } = await runsOf(() => runCli(['page', 'check', '--json'], { env, cwd }));
        const name = `${path.basename(folder)} ${mode.toString(8)}`;
        assert.equal(result.code, 2, `${name}: ${result.stderr}`);
        assert.equal(result.json.error.code, 'PROJECT_NOT_CHECKED', name);
        assert.match(result.json.error.message, /\.\/locked\/pages, which cannot be read \(EACCES\)/, name);
        assert.equal(started, false, name);
      } finally {
        await chmod(folder, 0o700);
      }
    }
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
    assert.match(plain(flag.stderr), /the server's copy of the pages, not the files in this folder/);
    assert.ok(flag.stderr.includes(`Site my-site (the only one there) on ${fake.origin} (--server)`), flag.stderr);
    const named = { ...env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const variable = await runCli(['page', 'check', '--site', 'my-site', '--json'], { env: named, cwd });
    assert.deepEqual(variable.json, PAGES);
    assert.ok(variable.stderr.includes(`Site my-site (--site) on ${fake.origin} (FOLIWAKE_SERVER)`), variable.stderr);
    await link(cwd);
    const linked = await runCli(['page', 'check'], { env, cwd });
    assert.equal(linked.code, 0, linked.stderr);
    assert.ok(linked.stderr.includes(`Site my-site on ${fake.origin} (this folder's link)`), linked.stderr);
    assert.match(plain(linked.stderr), /the server's copy of the pages, not the files in this folder/);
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
      assert.match(said, /--site alone is not enough/);
      assert.ok(said.includes(`--server ${fake.origin}`), said);
    }
    assert.equal(fake.rpcCalls('sites.status').length, before);
  });

  test('outside a project folder nothing changes, except that the server and the site are named', async () => {
    const run = await runCli(['site', 'status'], { env, cwd: home.root });
    assert.equal(run.code, 0, run.stderr);
    const line = `Site my-site (the only one there) on ${fake.origin} (your default server)`;
    assert.ok(run.stderr.includes(line), run.stderr);
  });

  test('project commands and whoami name the server on stderr, also with --json', async () => {
    const cwd = await project('named');
    await link(cwd);
    const site = `Site my-site on ${fake.origin} (this folder's link)`;
    const refused = [['publish', '--yes'], ['project', 'unpublish', 'content', '--yes'], ['preview']];
    for (const args of refused) {
      const run = await runCli([...args, '--json'], { env, cwd });
      assert.ok(run.stderr.includes(site), `${args.join(' ')}: ${run.stderr}`);
      assert.ok(run.json, run.stdout);
    }
    const who = await runCli(['whoami', '--json'], { env, cwd: home.root });
    assert.ok(who.json, who.stdout);
    assert.ok(who.stderr.includes(`Server ${fake.origin} (your default server)`), who.stderr);
  });

  test('the server is named before the first request, also when finding the site fails', async () => {
    const down = await startFakeCoreServer({
      handlers: {
        'sites.list': () => {
          throw { coreError: { code: 'UNAVAILABLE', message: 'no', category: 'unavailable', retryable: true } };
        },
      },
    });
    try {
      const args = ['site', 'status', '--server', down.origin, '--json'];
      const run = await runCli(args, { env: { ...env, FOLIWAKE_TOKEN: FAKE_TOKEN }, cwd: home.root });
      assert.equal(run.code, 1);
      assert.equal(run.json.error.code, 'UNAVAILABLE');
      assert.ok(run.stderr.includes(`Server ${down.origin} (--server)`), run.stderr);
    } finally {
      await down.close();
    }
  });

  test('a command for the whole server works in a project folder and names the server', async () => {
    const cwd = await project('whole');
    const run = await runCli(['site', 'list'], { env, cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /my-site/);
    assert.ok(run.stderr.includes(`Server ${fake.origin} (your default server)`), run.stderr);
  });
});

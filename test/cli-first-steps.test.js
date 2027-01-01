// The first ten minutes with the command line: how commands are printed to somebody who runs it with npx, which servers
// `create` and `connect` offer, what `docker install` asks, and the one next step each of them ends with.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { nextSteps } from '../packages/cli/dist/connect.js';
import { connectStep, laterConnectCommand } from '../packages/cli/dist/create-connect.js';
import { planSummary } from '../packages/cli/dist/docker/install-plan.js';
import { runInstall } from '../packages/cli/dist/docker/install.js';
import { planLines } from '../packages/cli/dist/docker/install-questions.js';
import { localServers } from '../packages/cli/dist/docker/local-servers.js';
import { askConnect, askNewSiteId } from '../packages/cli/dist/lib/prompts.js';
import { typedCommand } from '../packages/cli/dist/typed-command.js';
import { isOfProject } from '../packages/cli/dist/update/install-method.js';
import { siteCreateResult } from './fixtures/cli-answers.js';
import { CLEAN_ENV, cliHome, runCli } from './helpers/cli.js';
import { KEY, terminalIO } from './helpers/create.js';
import { FakeDocker, LINK, fakeContext } from './helpers/fake-docker.js';
import { startStubOrigin } from './helpers/stub-origin.js';

const PACKAGE = fileURLToPath(new URL('../packages/cli/', import.meta.url));
/** What makes a stub a Foliwake server. */
const VERSION = { api: 1, engine: '0.0.0', build: null, contract: 'faa87505afda8a37' };
const FOLIWAKE = { '/api/version': { body: JSON.stringify(VERSION) } };
/** Nothing listens there. */
const NOBODY = 'http://127.0.0.1:9';

describe('commands are printed as the reader runs them', () => {
  const attended = { argv: [], isAttended: true };

  test('the runner that fetched the tool; an installed one is `foliwake`', () => {
    assert.equal(typedCommand({ ...attended, runner: 'npx' }), 'npx foliwake');
    assert.equal(typedCommand({ ...attended, runner: 'pnpm dlx' }), 'pnpm dlx foliwake');
    assert.equal(typedCommand({ ...attended, runner: null }), 'foliwake');
  });

  test('a dependency runs with npx inside its project only', () => {
    const exists = (file) => file === '/work/site/node_modules/.bin/foliwake';
    const isOf = (dir, cwd) => isOfProject(dir, cwd, { exists });
    const npm = '/work/site/node_modules/@foliwake/cli';
    const pnpm = '/work/site/node_modules/.pnpm/@foliwake+cli@1.0.0/node_modules/@foliwake/cli';
    for (const dir of [npm, pnpm]) {
      assert.ok(isOf(dir, '/work/site'));
      assert.ok(isOf(dir, '/work/site/content/en'));
      assert.ok(!isOf(dir, '/work/other'));
    }
    assert.ok(!isOf('/usr/local/lib/node_modules/@foliwake/cli', '/work/site'));
  });

  test('a program and a log get `foliwake`, as before', () => {
    assert.equal(typedCommand({ runner: 'npx', argv: ['connect', '--json'], isAttended: true }), 'foliwake');
    assert.equal(typedCommand({ runner: 'npx', argv: ['connect'], isAttended: false }), 'foliwake');
  });

  describe('a copy in the folder of npx', () => {
    let home;
    let bin;
    before(async () => {
      home = await cliHome();
      // The real path of the package decides, so it is a copy and not a link; what it imports may be links.
      const folder = path.join(home.root, '_npx', '1a2b3c', 'node_modules', '@foliwake', 'cli');
      await mkdir(folder, { recursive: true });
      for (const name of ['dist', 'config', 'package.json']) {
        await cp(path.join(PACKAGE, name), path.join(folder, name), { recursive: true });
      }
      await symlink(path.join(PACKAGE, 'node_modules'), path.join(folder, 'node_modules'));
      bin = path.join(folder, 'dist', 'bin.js');
    });
    after(() => home.cleanup());

    /** `servers` of that copy, which names a command; its stdout passes for a terminal. */
    function inTerminal(args) {
      const marked = 'process.stdout.isTTY = true; process.stdout.getWindowSize = () => [120, 40];';
      const isTerminal = `data:text/javascript,${encodeURIComponent(marked)}`;
      const options = { cwd: home.cwd, env: { ...CLEAN_ENV, ...home.env, NO_COLOR: '1' }, timeout: 60_000 };
      return new Promise((resolve, reject) => {
        execFile(process.execPath, ['--import', isTerminal, bin, ...args], options, (error, stdout) =>
          error ? reject(error) : resolve(stdout),
        );
      });
    }

    test('`npx foliwake` in a terminal, `foliwake` in a pipe', async () => {
      assert.match(await inTerminal(['servers']), /`npx foliwake login <server>`/);
      const piped = await runCli(['servers'], { env: home.env, cwd: home.cwd, bin });
      assert.equal(piped.code, 0, piped.stderr);
      assert.match(piped.stdout, /; `foliwake login <server>`/);
    });
  });
});

describe('the servers that are offered', () => {
  let home;
  let server;
  let saved;
  const readProfiles = async (servers) => {
    await mkdir(home.env.FOLIWAKE_CONFIG_DIR, { recursive: true });
    const profile = { principal: 'p', memberships: [], installation: true, signedInAt: '', store: 'file' };
    const entries = servers.map((origin) => [origin, { ...profile, email: 'cook@example.com' }]);
    const profiles = { default: servers[0] ?? null, servers: Object.fromEntries(entries), signedOut: [] };
    await writeFile(path.join(home.env.FOLIWAKE_CONFIG_DIR, 'servers.json'), JSON.stringify(profiles));
  };
  before(async () => {
    home = await cliHome();
    server = await startStubOrigin(FOLIWAKE);
    // connectStep reads the sign-ins and FOLIWAKE_SERVER of this process's environment.
    saved = { ...process.env };
    for (const name of Object.keys(process.env)) if (name.startsWith('FOLIWAKE_')) delete process.env[name];
    Object.assign(process.env, home.env);
  });
  after(async () => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    await server.close();
    await home.cleanup();
  });

  /** The connect step with these servers in Docker, up to the sign-in: which server it chose, and what was shown. */
  async function choose(script, { wantsServer, local = [], known = [] }) {
    await readProfiles(known);
    const term = terminalIO(home.cwd, process.env, script);
    const said = [];
    const signIns = [];
    let chosen = null;
    const io = { out: (text = '') => said.push(text), err: (text = '') => said.push(text) };
    const step = {
      target: home.cwd,
      siteId: 'kitchen',
      committed: true,
      interactive: true,
      createSite: false,
      linkSite: undefined,
      server: undefined,
      relink: false,
      wantsServer,
      findLocal: async () => local,
      prompts: term.io.prompts,
      onServer: (origin) => (chosen = origin),
      signIn: async (origin) => {
        signIns.push(origin);
        return false;
      },
    };
    const exit = await connectStep(step, io);
    return { exit, signIns, server: chosen, screen: term.screen(), said: said.join('\n') };
  }
  const ENTER = [[/server\?/, KEY.enter]];
  const local = () => ({ name: 'kitchen-tour', origin: server.origin });

  test('create without any server: Enter is "Not now"; no address is offered', async () => {
    const run = await choose(ENTER, { wantsServer: false });
    assert.equal(run.exit, null);
    assert.deepEqual(run.signIns, []);
    assert.match(run.screen, /● Not now/);
    assert.doesNotMatch(run.screen, /localhost/);
    assert.equal(run.said, '');
  });

  test('a server of this computer that does not answer is not offered', async () => {
    const run = await choose(ENTER, { wantsServer: false, local: [{ name: 'asleep', origin: NOBODY }] });
    assert.deepEqual(run.signIns, []);
    assert.doesNotMatch(run.screen, /asleep/);
  });

  for (const wantsServer of [false, true]) {
    test(`${wantsServer ? 'connect' : 'create'}: never signed in: a server of this computer by its name, one Enter`, async () => {
      const run = await choose(ENTER, { wantsServer, local: [local()] });
      assert.deepEqual(run.signIns, [server.origin]);
      assert.match(run.screen, new RegExp(`● kitchen-tour on this computer \\(${server.origin}\\) — sign in`));
      assert.doesNotMatch(run.screen, /Server address/);
    });
  }

  describe('a team server was used before, and one runs on this computer', () => {
    let team;
    before(async () => {
      team = await startStubOrigin(FOLIWAKE);
    });
    after(() => team.close());
    const both = (wantsServer, known) => ({ wantsServer, local: [local()], known });
    /** The labels of the list as it was first drawn. */
    const listed = ({ screen }) => [...screen.matchAll(/[●○] (.+)/g)].map(([, label]) => label.trim()).slice(0, 4);

    for (const wantsServer of [false, true]) {
      const command = wantsServer ? 'connect' : 'create';

      test(`${command}: Enter takes the team server; the local one is listed after it, once`, async () => {
        for (const known of [[team.origin], [team.origin, server.origin]]) {
          const run = await choose(ENTER, both(wantsServer, known));
          assert.deepEqual(listed(run).slice(0, 2), [
            `${team.origin} — cook@example.com · default`,
            `kitchen-tour on this computer (${server.origin}) — ${known.length === 1 ? 'sign in' : 'cook@example.com'}`,
          ]);
          assert.deepEqual(listed(run).slice(2), ['Another server…', 'Not now']);
          assert.match(run.screen, new RegExp(`● ${team.origin} `));
          assert.deepEqual(run.signIns, [], 'it is signed in to');
          assert.equal(run.server, team.origin);
        }
      });

      test(`${command}: a team server that does not answer: Enter does not take the local one`, async () => {
        const script = wantsServer ? [...ENTER, [/Server address/, KEY.ctrlC]] : ENTER;
        const run = await choose(script, both(wantsServer, [NOBODY]));
        assert.match(run.screen, wantsServer ? /● Another server/ : /● Not now/);
        assert.match(run.screen, /○ kitchen-tour on this computer/);
        assert.equal(run.server, null);
        assert.equal(run.exit, null);
      });
    }

    test('the local one is the default one: Enter takes it, by its name', async () => {
      const run = await choose(ENTER, both(true, [server.origin, team.origin]));
      assert.match(run.screen, /● kitchen-tour on this computer \(\S+\) — cook@example\.com · default/);
      assert.equal(run.server, server.origin);
    });
  });

  test('another website at the address of a server is no server', async () => {
    const pages = { '/api/version': { headers: { 'content-type': 'text/html' }, body: '<h1>A shop</h1>' } };
    const otherApi = { '/api/version': { body: '{"api":1}' } };
    for (const routes of [{}, pages, otherApi, { '/api/version': { status: 302, headers: { location: '/' } } }]) {
      const website = await startStubOrigin(routes);
      const run = await choose(ENTER, {
        wantsServer: false,
        local: [{ name: 'asleep', origin: website.origin }],
        known: [website.origin],
      });
      await website.close();
      assert.match(run.screen, /● Not now/);
      assert.doesNotMatch(run.screen, /asleep/);
      assert.equal(run.server, null);
    }
  });

  test('a server with a sign-in that does not answer is named and not offered', async () => {
    const run = await choose(ENTER, { wantsServer: false, known: [NOBODY] });
    assert.deepEqual(run.signIns, []);
    assert.equal(run.said, `${NOBODY} does not answer now, so it is not offered.`);
    assert.match(run.screen, /● Not now/);
  });

  test('connect without any server: how to get one; an empty address is asked again', async () => {
    const script = [
      [/server\?/, KEY.enter],
      [/Server address/, KEY.enter],
      [/Give the server address/, KEY.ctrlC],
    ];
    const run = await choose(script, { wantsServer: true });
    assert.match(run.said, /No local server found; `foliwake docker install` sets one up\./);
    assert.deepEqual(run.signIns, []);
  });
});

describe('the servers in Docker on this computer', () => {
  const contextWith = (docker) => fakeContext({ docker });
  const containerAt = (publicOrigin, more = {}) => ({
    env: [`FOLIWAKE_PUBLIC_ORIGIN=${publicOrigin}`],
    ports: [{ port: Number(new URL(publicOrigin).port) }],
    ...more,
  });

  test('running instances with an address of this computer', async () => {
    const docker = new FakeDocker();
    docker.addContainer({ project: 'kitchen-tour', ...containerAt('http://localhost:8080') });
    docker.addContainer({ project: 'asleep', ...containerAt('http://localhost:8081', { state: 'exited' }) });
    docker.addContainer({ project: 'public', ...containerAt('https://foliwake.example.com') });
    docker.addContainer({ project: 'moved', ...containerAt('http://localhost:8082', { ports: [{ port: 9000 }] }) });
    const elsewhere = { ports: [{ port: 8083, host: '192.168.1.5' }] };
    docker.addContainer({ project: 'elsewhere', ...containerAt('http://localhost:8083', elsewhere) });
    const made = contextWith(docker);
    assert.deepEqual(await localServers(made.ctx), [{ name: 'kitchen-tour', origin: 'http://localhost:8080' }]);
    docker.engineHost = 'ssh://me@example.com';
    assert.deepEqual(await localServers(made.ctx), [], 'that Docker is on another computer');
    made.remove();
  });

  test('without Docker there are none, and nothing is said', async () => {
    const made = contextWith(new FakeDocker());
    const missing = async () => {
      throw new Error('no docker');
    };
    assert.deepEqual(await localServers({ ...made.ctx, docker: { run: missing } }), []);
    assert.equal(made.text(), '');
    made.remove();
  });
});

describe('docker install in a terminal', () => {
  const cleanups = [];
  after(() => cleanups.forEach((remove) => remove()));

  function terminal(answers, options = {}) {
    const made = fakeContext({ interactive: true, answers, ...options });
    cleanups.push(made.remove);
    return made;
  }
  const CHANGE = 'Change any of this?';
  const OPEN = 'Open it in your browser now?';
  const upOf = (made) => made.docker.calls.some((call) => call.args.includes('up'));

  test('asks for the e-mail only, shows the rest and asks once whether to change it', async () => {
    const answers = ['cook@example.com', false, false];
    const made = terminal(answers);
    assert.equal(await runInstall(made.ctx, {}), 0);
    assert.deepEqual(made.asked, ['Your e-mail, for the first account (no mail is sent)', CHANGE, OPEN]);
    assert.deepEqual(made.notes, [
      [
        'Your server',
        'Name       foliwake',
        'Address    http://localhost:8080',
        'Reachable  from this computer only',
        'Sites      in a Docker volume of this computer',
        'Traces     off',
      ],
    ]);
  });

  test('changing asks for the rest, and not for the e-mail again', async () => {
    const answers = ['cook@example.com', true, 'kitchen', '127.0.0.1', '8090', '', 'volume', 'none', false];
    const made = terminal(answers);
    assert.equal(await runInstall(made.ctx, {}), 0);
    assert.deepEqual(answers, []);
    assert.equal(made.asked.filter((message) => /e-mail/.test(message)).length, 1);
    assert.ok(made.out.includes('Foliwake is ready at http://localhost:8090/'));
    assert.ok(made.err.includes('Installing kitchen · ghcr.io/foliwake/foliwake:main'));
  });

  test('--storage s3 asks for what has no default, once, and never shows it', async () => {
    const secrets = ['key-id-1', 'secret-key-1'];
    const answers = ['cook@example.com', 'https://s3.example.com', ...secrets, true, ...['foliwake', '127.0.0.1', '']];
    answers.push('', '', '', true, 'none', false);
    const made = terminal(answers);
    assert.equal(await runInstall(made.ctx, { storage: 's3' }), 0);
    assert.deepEqual(answers, []);
    const shown = `${made.text()}${JSON.stringify(made.notes)}`;
    for (const secret of secrets) assert.ok(!shown.includes(secret));
  });

  test('--yes, and a command line that leaves nothing open, are not asked whether to change anything', async () => {
    const agreed = terminal(['cook@example.com', false]);
    assert.equal(await runInstall(agreed.ctx, {}, { isAgreed: true }), 0);
    assert.ok(!agreed.asked.includes(CHANGE));
    const complete = terminal([false]);
    const request = {
      name: 'kitchen',
      bind: '127.0.0.1',
      port: '8080',
      publicOrigin: 'http://localhost:8080',
      ownerEmail: 'cook@example.com',
      storage: 'volume',
      traces: 'none',
    };
    assert.equal(await runInstall(complete.ctx, request), 0);
    assert.deepEqual(complete.asked, [OPEN]);
  });

  test('a second instance: its name is asked, with a free one suggested', async () => {
    const docker = new FakeDocker();
    docker.addContainer({ project: 'foliwake', ports: [{ port: 8080 }] });
    const made = terminal(['', 'cook@example.com', false, false], { docker });
    assert.equal(await runInstall(made.ctx, {}), 0);
    assert.equal(made.asked[0], 'Instance name');
    assert.match(made.notes[0].join('\n'), /Name {7}foliwake-2\nAddress {4}http:\/\/localhost:8081/);
  });

  test('kept data is asked about once, also when something is changed', async () => {
    const docker = new FakeDocker();
    docker.addVolume('old_data', { 'dev.foliwake.instance': 'old', 'dev.foliwake.role': 'data' });
    const made = terminal([true, true, '127.0.0.1', '8085', '', 'volume', 'none', false], { docker });
    assert.equal(await runInstall(made.ctx, { name: 'old' }), 0);
    assert.equal(made.asked.filter((message) => /Use its sites and accounts/.test(message)).length, 1);
    assert.equal(made.err.filter((line) => /data volume old_data of an earlier/.test(line)).length, 1);
  });

  test('nothing is started before the last question', async () => {
    const made = terminal(['cook@example.com']);
    await assert.rejects(runInstall(made.ctx, {}), /unexpected question: Change any of this/);
    assert.ok(!upOf(made));
  });

  test('the next step fits the folder', async () => {
    const next = async (cwd) => {
      const made = terminal(['cook@example.com', false, false]);
      assert.equal(await runInstall(made.ctx, {}, { cwd }), 0);
      assert.ok(made.out.some((line) => line.includes(LINK)));
      return made.out.find((line) => line.startsWith('Next: '));
    };
    const home = await cliHome();
    cleanups.push(home.cleanup);
    const here = '--server http://localhost:8080';
    assert.equal(await next(home.cwd), `Next: foliwake create my-site ${here}`);
    await writeFile(path.join(home.cwd, 'foliwake.config.json'), '{}');
    assert.equal(await next(home.cwd), `Next: foliwake connect ${here}`);
    await mkdir(path.join(home.cwd, '.foliwake'));
    const link = (server) => JSON.stringify({ server, site: 'kitchen', org: 'default' });
    await writeFile(path.join(home.cwd, '.foliwake/connection.json'), link('http://localhost:8080'));
    assert.equal(await next(home.cwd), 'Next: foliwake preview');
    await writeFile(path.join(home.cwd, '.foliwake/connection.json'), link('https://foliwake.example'));
    assert.equal(await next(home.cwd), `Next: foliwake create my-site ${here}`, 'this project has its server');
    assert.ok((await readdir(home.cwd)).includes('foliwake.config.json'));
  });
});

describe('the summary of an install', () => {
  const plan = {
    name: 'prod',
    image: 'x',
    bind: '127.0.0.1',
    port: 8081,
    publicOrigin: 'https://foliwake.example.com',
    domain: 'example.com',
    storage: { kind: 'volume' },
    jaeger: null,
    otlp: null,
  };
  const valueOf = (name, more) =>
    planLines({ ...plan, ...more })
      .find((line) => line.startsWith(name))
      ?.slice(11);

  test('a public address: the domain and the port that a proxy needs; who reaches it', () => {
    assert.equal(valueOf('Domain'), '<site>.live.example.com');
    assert.equal(valueOf('Reachable'), 'from this computer only, at 127.0.0.1:8081');
    assert.equal(valueOf('Reachable', { bind: '::1' }), 'from this computer only, at [::1]:8081');
    assert.equal(valueOf('Reachable', { bind: '0.0.0.0' }), 'from everywhere, at 0.0.0.0:8081');
    assert.equal(valueOf('Reachable', { bind: '192.168.1.5' }), 'at 192.168.1.5:8081');
  });

  test('S3: the region, the buckets and who makes them; no secret of an address', () => {
    const s3 = { kind: 's3', endpoint: 'https://me:pass@s3.example.com/eu?sig=hidden', region: 'eu-1' };
    const storage = { ...s3, bucket: 'foliwake-{org}-{site}', createBuckets: true };
    const otlp = { endpoint: 'https://otlp.example.com/v1?key=hidden', headers: null };
    assert.equal(valueOf('Sites', { storage }), 'at https://s3.example.com/eu, region eu-1');
    assert.equal(valueOf('Buckets', { storage }), 'foliwake-{org}-{site}; the server creates them');
    const own = { ...storage, createBuckets: false };
    assert.equal(valueOf('Buckets', { storage: own }), 'foliwake-{org}-{site}; you create them');
    const shown = `${planLines({ ...plan, storage, otlp }).join('\n')}${planSummary({ ...plan, storage, otlp })}`;
    assert.doesNotMatch(shown, /pass|hidden/);
  });
});

describe('a site with the id of the folder is there already', () => {
  const ask = async (script, sites, question = askConnect) => {
    const term = terminalIO(process.cwd(), process.env, script);
    const on = { server: 'https://foliwake.example', site: 'kitchen', mayCreate: true, sites };
    return { answer: await question(term.io.prompts, on), screen: term.screen() };
  };

  test('Enter neither creates nor links; both are offered, with the id', async () => {
    const { answer, screen } = await ask([[/already/, KEY.enter]], ['kitchen']);
    assert.equal(answer, null);
    assert.match(screen, /Site "kitchen" already exists on https:\/\/foliwake\.example/);
    assert.match(screen, /○ Link the existing site "kitchen"[^]*○ Create a site with another id[^]*● Not now/);
  });

  test('without one Enter creates it, as before', async () => {
    const { answer } = await ask([[/Site on/, KEY.enter]], ['other']);
    assert.deepEqual(answer, { create: 'kitchen' });
  });

  test('another id: a taken one is refused, the suggestion is free', async () => {
    const question = { rejected: 'kitchen', why: 'is taken', suggestion: 'kitchen-2', taken: ['kitchen'] };
    const script = [
      [/Id of the new site/, `kitchen${KEY.enter}`],
      [/There is a site "kitchen" already/, `\x15${KEY.enter}`],
    ];
    const { answer } = await ask(script, [], (prompts) => askNewSiteId(prompts, question));
    assert.equal(answer, 'kitchen-2');
  });
});

describe('the end of connect', () => {
  const GUIDE = 'https://docs.foliwake.org/guide/branch-previews#connect-the-repository';
  const SERVER = 'https://foliwake.example';
  const here = { server: SERVER, folder: process.cwd() };

  test('without a repository: one next step, and where the rest is', () => {
    assert.deepEqual(nextSteps(siteCreateResult, { ...here, repository: null }), [
      'Next: foliwake preview',
      `Deploy from GitHub: ${GUIDE}`,
    ]);
  });

  test('with a repository: the same next step first, then its steps with the values of this site', () => {
    const repository = 'https://github.com/acme/my-site';
    const lines = nextSteps(siteCreateResult, { ...here, repository });
    assert.deepEqual(lines.slice(0, 3), ['Next: foliwake preview', '', `Deploy from ${repository} (guide: ${GUIDE}):`]);
    const text = lines.join('\n');
    assert.match(text, /`foliwake credential set MY_SITE__CODE_TOKEN --from-stdin`/);
    assert.match(text, /`foliwake account keys create --site my-site --label github-actions --server \S+example`/);
    for (const variable of [
      `FOLIWAKE_SERVER=${SERVER}`,
      'FOLIWAKE_SITE_ID=my-site',
      'FOLIWAKE_PREVIEW_URL=https://my-site.preview.example.com/',
      'FOLIWAKE_PRODUCTION_URL=https://my-site.example.com/',
    ]) {
      assert.ok(lines.includes(`       ${variable}`), variable);
    }
    const turnOn = lines.slice(lines.findIndex((line) => line.startsWith('  4. Turn on what you want')) + 1);
    assert.deepEqual(turnOn, [
      '       BRANCH_PREVIEWS_ENABLED=true: every branch but main gets a preview',
      '       FRONTEND_PRODUCTION_DEPLOY_ENABLED=true: every push to main goes live when its checks pass, unless the ' +
        "site's setting codeRelease is manual",
    ]);
  });

  test('GitHub cannot reach a server on this computer: one line, no steps', () => {
    const local = { server: 'http://localhost:8080', folder: process.cwd(), repository: 'https://github.com/a/b' };
    assert.deepEqual(nextSteps(siteCreateResult, local), [
      'Next: foliwake preview',
      '',
      `GitHub's runners need a server they can reach. Guide: ${GUIDE}`,
    ]);
  });

  test('a site without code has no preview yet: its code comes first', () => {
    const waiting = { ...siteCreateResult, releaseOne: { state: 'waiting' } };
    const [next] = nextSteps(waiting, { ...here, repository: null });
    assert.match(
      next,
      /^Next: this site has no code, which a preview needs\. .*512 KiB.* connect --create <id> --force --server https:\/\/foliwake\.example$/,
    );
    const [push] = nextSteps(waiting, { ...here, repository: 'https://github.com/a/b' });
    assert.equal(push, 'Next: push your code to https://github.com/a/b, then foliwake code prepare');
  });

  test('from `create`, which runs beside the new folder: the way into it', () => {
    const folder = path.join(process.cwd(), 'my kitchen');
    const [next] = nextSteps(siteCreateResult, { server: SERVER, folder, repository: null });
    assert.equal(next, "Then: cd 'my kitchen' && foliwake preview");
  });

  test('not connected by `create`: nothing was named, so the command names nothing', () => {
    const later = { cwd: '/work', target: '/work/my-kitchen', link: false, server: null };
    assert.equal(laterConnectCommand({ ...later, site: null }), 'cd my-kitchen && foliwake connect');
    const named = laterConnectCommand({ ...later, site: 'kitchen' });
    assert.equal(named, 'cd my-kitchen && foliwake connect --create kitchen');
  });
});

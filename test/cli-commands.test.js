// @foliwake/cli: the remote commands against a fake server driven by the contract's manifest. The texts are the
// engine CLI's for the same answers (checked side by side when the commands moved); --json prints the answer.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { PROCEDURES } from '@foliwake/core-contract';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';

const { SR, SR_OLD } = answers;

const HANDLERS = {
  'sites.list': () => answers.sitesList,
  'sites.status': () => answers.siteStatus,
  'credentials.list': () => answers.credentialsList,
  'account.keys.list': () => answers.keysList,
  'account.keys.ci': () => [],
  'branches.list': () => answers.branchesList,
  'channels.rollbackChanges': ({ to }) => ({
    live: SR,
    to,
    pages: [],
    pagesAfter: 1,
    code: { changes: true, live: 'cd_live', to: 'cd_old' },
  }),
  'channels.rollback': () => answers.operation('rollback', null, 'queued'),
  'operations.wait': () => answers.operation('rollback', answers.releaseResult),
  'operations.get': () => answers.operation('rollback', answers.releaseResult),
  'org.create': (input) => ({ ...input, membership: { role: 'admin', live: false, sites: null } }),
  'sites.delete': (input) => ({ site: input.site, org: 'acme-org', livePages: 0, foldersSetAside: 2, bucket: 'kept' }),
  'sites.previewToken': (input) => ({
    site: input.site,
    username: 'preview',
    token: 'pt-0123456789abcdef',
    variable: 'MY_SITE__PREVIEW_TOKEN',
  }),
};

describe('remote commands with FOLIWAKE_SERVER and FOLIWAKE_TOKEN (CI)', () => {
  let fake;
  let home;
  let env;
  before(async () => {
    fake = await startFakeCoreServer({ handlers: { ...HANDLERS } });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });
  const cli = (args) => runCli(args, { env, cwd: home.cwd });

  test('site status: the only site of the server, the same lines as the engine CLI; --json is the answer', async () => {
    const run = await cli(['site', 'status']);
    assert.equal(run.code, 0, run.stderr);
    const lines = run.stdout.split('\n');
    assert.deepEqual(lines.slice(0, 3), [
      'Site       my-site',
      'Live       release 7 · 2026-11-18 01:02 UTC',
      'Preview    none',
    ]);
    assert.match(run.stdout, /^Pending {4}nothing$/m);
    assert.deepEqual(fake.rpcCalls('sites.status').at(-1).input, { site: 'my-site' });
    const json = await cli(['site', 'status', '--json']);
    assert.deepEqual(json.json, answers.siteStatus);
  });

  test('site list, credential list, account keys list, branch list: text and JSON', async () => {
    const list = await cli(['site', 'list']);
    assert.match(list.stdout, /^my-site\n {2}org {13}acme-org\n/);
    const credentials = await cli(['credential', 'list']);
    assert.equal(
      credentials.stdout,
      'DRIVE_KEY: set (file) · updated 2026-11-18T01:02:03.000Z · used by my-site/docs\n',
    );
    assert.deepEqual((await cli(['credential', 'list', '--json'])).json, answers.credentialsList);
    const keys = await cli(['account', 'keys', 'list', '--json']);
    assert.deepEqual(keys.json, { computers: answers.keysList, ci: [] });
    const branches = await cli(['branch', 'list']);
    assert.match(
      branches.stdout,
      /^main \(default\) +cd_b{32} {2}- {2}https:\/\/main--0123abcd\.preview\.example\.com\/\n$/,
    );
  });

  test('org list and org create; site delete with --confirm (the bucket is kept and said so)', async () => {
    const orgs = await cli(['org', 'list']);
    assert.equal(orgs.code, 0, orgs.stderr);
    assert.equal(orgs.stdout, 'acme-org (Acme)  admin, every site\n', 'live is a developer flag');
    const created = await cli(['org', 'create', 'labs', '--name', 'Labs', '--json']);
    assert.equal(created.code, 0, created.stderr);
    assert.deepEqual(fake.rpcCalls('org.create').at(-1).input, { id: 'labs', name: 'Labs' });
    const deleted = await cli(['site', 'delete', '--confirm', 'my-site']);
    assert.equal(deleted.code, 0, deleted.stderr);
    assert.deepEqual(fake.rpcCalls('sites.delete').at(-1).input, { site: 'my-site', confirm: 'my-site' });
    assert.match(deleted.stdout, /^Deleted site my-site \(organisation acme-org\) from the server\./);
    assert.match(deleted.stdout, /bucket was NOT touched/);
    const unasked = await cli(['site', 'delete']);
    assert.equal(unasked.code, 2, 'without a terminal --confirm is needed');
  });

  test('site preview-token: a mutation (audited by the server); the token on its own line; --json', async () => {
    const run = await cli(['site', 'preview-token', '--site', 'my-site']);
    assert.equal(run.code, 0, run.stderr);
    const [call] = fake.rpcCalls('sites.previewToken');
    assert.equal(call.method, 'POST');
    assert.deepEqual(call.input, { site: 'my-site' });
    assert.equal(run.stdout.split('\n')[1], 'pt-0123456789abcdef');
    assert.match(run.stdout, /FOLIWAKE_PREVIEW_TOKEN; never commit it/);
    const json = await cli(['site', 'preview-token', '--site', 'my-site', '--json']);
    assert.equal(JSON.parse(json.stdout).token, 'pt-0123456789abcdef');
  });

  test('site preview-token: refused for a non-admin; the server error, nothing on stdout', async () => {
    const message = 'Only site admins see the token.';
    fake.handlers['sites.previewToken'] = () => {
      throw { status: 403, coreError: { category: 'forbidden', code: 'FORBIDDEN', retryable: false, message } };
    };
    const run = await cli(['site', 'preview-token', '--site', 'my-site']);
    assert.notEqual(run.code, 0);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /Only site admins/);
  });

  test('release rollback: a mutation, followed to its commit in slices; the release report', async () => {
    const run = await cli(['release', 'rollback', SR_OLD, '--expect', SR, '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.stdout, `Rolled back to ${SR_OLD} (${SR}, generation 8).\n`);
    const [call] = fake.rpcCalls('channels.rollback');
    assert.equal(call.method, 'POST');
    assert.deepEqual(call.input, { site: 'my-site', to: SR_OLD, expect: { live: SR } });
    assert.ok(fake.rpcCalls('operations.wait').length >= 1);
    const json = await cli(['release', 'rollback', SR_OLD, '--expect', SR, '--yes', '--json']);
    assert.equal(json.json.kind, 'rollback');
  });

  test('--config and --content need the engine; so do preview --site and operation recover --break-lock', async () => {
    for (const args of [
      ['site', 'status', '--config', 'x.json'],
      ['page', 'check', '--content', '.'],
      ['preview', '--site', 'my-site'],
      ['operation', 'recover', '--break-lock'],
    ]) {
      const run = await cli(args);
      assert.equal(run.code, 2, args.join(' '));
      assert.match(run.stderr, /needs the Foliwake engine/, args.join(' '));
    }
  });

  test('--timings reports the total time on stderr only', async () => {
    const run = await cli(['source', 'sync', '--timings', '--input', '{"site":"my-site","target":{"all":true}}']);
    assert.match(run.stderr, /timings: sync \d+ ms in total \(phase timings need the engine\)/);
  });
});

describe('a folder linked to a site', () => {
  let fake;
  let home;
  before(async () => {
    fake = await startFakeCoreServer({ handlers: { ...HANDLERS } });
    home = await cliHome();
    await mkdir(path.join(home.cwd, '.foliwake'), { recursive: true });
    const connection = { server: fake.origin, site: 'linked-site', org: 'acme-org' };
    await writeFile(path.join(home.cwd, '.foliwake', 'connection.json'), JSON.stringify(connection));
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });

  test('names the server and the default --site; FOLIWAKE_TOKEN goes with FOLIWAKE_SERVER only', async () => {
    const env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const run = await runCli(['site', 'status', '--json'], { env, cwd: home.cwd });
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(fake.rpcCalls('sites.status').at(-1).input, { site: 'linked-site' });
    const other = await runCli(['site', 'status', '--site', 'my-site'], { env, cwd: home.cwd });
    assert.equal(other.code, 0);
    assert.deepEqual(fake.rpcCalls('sites.status').at(-1).input, { site: 'my-site' });
  });

  test('without a sign-in for its server: UNAUTHORIZED and the login hint', async () => {
    const run = await runCli(['site', 'status'], { env: home.env, cwd: home.cwd });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /UNAUTHORIZED/);
    assert.match(run.stderr, new RegExp(`Sign in with \`foliwake login ${fake.origin}\``));
  });
});

describe('page check on a site whose source was never read', () => {
  let fake;
  let home;
  const message = 'A content source of this site has no selected snapshot; sync it first.';
  const notSynced = () => {
    throw failure('SOURCE_NOT_SYNCED', 'refused', message);
  };
  before(async () => {
    fake = await startFakeCoreServer({ handlers: { ...HANDLERS, 'content.validate': notSynced } });
    home = await cliHome();
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });

  test('SOURCE_NOT_SYNCED names the next command: preview for a project folder, source sync otherwise', async () => {
    const env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const run = await runCli(['page', 'check', '--site', 'my-site'], { env, cwd: home.cwd });
    assert.equal(run.code, 1);
    const said = run.stderr.replace(/\s*›\s*/g, ' ').replace(/\s+/g, ' ');
    assert.match(said, /SOURCE_NOT_SYNCED: A content source of this site has no selected snapshot/);
    assert.match(said, /Pages from a project folder reach the server with `foliwake preview`/);
    assert.match(said, /Other sources: `foliwake source sync`\./);
  });
});

describe('page check of another site than the one the folder is linked to', () => {
  test('the command that restores a picture names the site and the server that were asked', async () => {
    const diagnostic = (name) => ({
      ...{ code: 'CONTENT_ASSET_TRASHED', severity: 'error', file: 'a.md', line: 1, column: 1 },
      ...{ component: null, field: null, message: 'It is in the trash.' },
      fix: `Restore it: \`foliwake asset restore ${name}\`. Or name another picture.`,
    });
    const answer = { diagnostics: ['logo', "'~as_1'"].map(diagnostic), pages: 1, errors: 2, warnings: 0 };
    const [found] = answer.diagnostics;
    const problem = { ...found, hint: found.fix, details: found.fix };
    const synced = { results: [{ source: 'content', diagnostics: [found], problems: [problem] }] };
    const handlers = {
      ...HANDLERS,
      'content.validate': () => ({ ...answer, provisional: false }),
      'operations.get': () => answers.operation('sync', synced),
    };
    const fake = await startFakeCoreServer({ handlers });
    const home = await cliHome();
    try {
      const env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
      const run = await runCli(['page', 'check', '--site', 'other'], { env, cwd: home.cwd });
      for (const name of ['logo', "'~as_1'"]) {
        const command = `\`foliwake asset restore ${name} --site other --server ${fake.origin}\``;
        assert.ok(run.stdout.includes(command), run.stdout);
      }
      const target = `logo --site other --server ${fake.origin}\``;
      const { diagnostics } = (await runCli(['page', 'check', '--site', 'other', '--json'], { env, cwd: home.cwd }))
        .json;
      assert.ok(diagnostics[0].fix.includes(target), diagnostics[0].fix);
      const { fix: _fix, ...others } = diagnostics[0];
      const { fix: _sent, ...sent } = found;
      assert.deepEqual(others, sent, 'nothing else is changed');
      const got = (await runCli(['operation', 'get', 'op_1', '--site', 'other', '--json'], { env, cwd: home.cwd }))
        .json;
      const [result] = got.result.results;
      assert.ok(result.diagnostics[0].fix.includes(target), JSON.stringify(got));
      assert.ok(result.problems[0].hint.includes(target), JSON.stringify(got));
      assert.equal(result.problems[0].details, found.fix, 'the text of the engine stays');
    } finally {
      await fake.close();
      await home.cleanup();
    }
  });
});

describe('a server older than the CLI', () => {
  let fake;
  let home;
  before(async () => {
    const manifest = { ...PROCEDURES };
    delete manifest['sites.status'];
    fake = await startFakeCoreServer({ handlers: { ...HANDLERS }, manifest });
    home = await cliHome();
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });

  test('PROCEDURE_UNKNOWN, with the hint to update the server or use an older CLI', async () => {
    const env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const run = await runCli(['site', 'status', '--site', 'my-site'], { env, cwd: home.cwd });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /PROCEDURE_UNKNOWN/);
    assert.match(run.stderr, /The server is older than this CLI \(@foliwake\/cli 0\.\d+\.\d+\)/);
    const json = await runCli(['site', 'status', '--site', 'my-site', '--json'], { env, cwd: home.cwd });
    assert.equal(json.json.error.code, 'PROCEDURE_UNKNOWN');
  });
});

describe('create', () => {
  let fake;
  let home;
  const created = answers.siteCreateResult;
  before(async () => {
    const handlers = {
      ...HANDLERS,
      'sites.create': (input) => ({ ...answers.operation('create', null, 'queued'), site: input.site }),
      'operations.wait': (input) => ({ ...answers.operation('create', created), site: input.site }),
      'operations.get': (input) => ({ ...answers.operation('create', created), site: input.site }),
    };
    fake = await startFakeCoreServer({ handlers });
    home = await cliHome();
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });

  test('create my-site --no-interactive --server … --create-site: the project, then its site', async () => {
    const identity = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com' };
    const committer = { GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
    const env = { ...home.env, ...identity, ...committer, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const args = ['create', 'my-site', '--no-interactive', '--server', fake.origin, '--create-site'];
    const run = await runCli(args, { env, cwd: home.cwd });
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /Checked with @foliwake\/site-check/);
    const [call] = fake.rpcCalls('sites.create');
    assert.equal(call.input.site, 'my-site');
    assert.match(call.input.code.commit, /^[0-9a-f]{40}$/, 'the first commit is sent as a bundle');
    const link = JSON.parse(await readFile(path.join(home.cwd, 'my-site', '.foliwake', 'connection.json'), 'utf8'));
    assert.deepEqual(link, { server: fake.origin, site: 'my-site', org: 'acme-org' });
  });

  test('a folder name that is no valid new site id: refused without a terminal, nothing written', async () => {
    const env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const before = fake.rpcCalls('sites.create').length;
    for (const extra of [[], ['--server', fake.origin, '--create-site']]) {
      const run = await runCli(['create', 'foli-test1-site', '--no-interactive', ...extra], { env, cwd: home.cwd });
      assert.equal(run.code, 2, `${run.stdout}\n${run.stderr}`);
      const said = run.stderr.replace(/\s*›\s*/g, ' ');
      assert.match(said, /The site id "foli-test1-site" cannot be used for a new site on a server\. Up to 12/);
      assert.match(said, /pass --site foli-test1 \(or another valid id\)/);
      assert.ok(!existsSync(path.join(home.cwd, 'foli-test1-site')), `${extra.join(' ')}: nothing written`);
    }
    assert.equal(fake.rpcCalls('sites.create').length, before, 'nothing sent');
  });

  test('--site with a long folder name: the folder keeps its name, the site gets the id', async () => {
    const identity = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com' };
    const committer = { GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
    const env = { ...home.env, ...identity, ...committer, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
    const args = ['create', 'foli-test1-site', '--site', 'foli-test1', '--no-interactive', '--create-site'];
    const run = await runCli(args, { env, cwd: home.cwd });
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    const call = fake.rpcCalls('sites.create').find((each) => each.input.site === 'foli-test1');
    assert.ok(call, 'the site is created with the given id');
    const config = path.join(home.cwd, 'foli-test1-site', 'foliwake.config.json');
    assert.equal(JSON.parse(await readFile(config, 'utf8')).sites[0].id, 'foli-test1', 'the local id is the same');
  });

  test('--no-connect: no new site, so a long folder name is fine', async () => {
    const run = await runCli(['create', 'a-long-folder-name', '--no-interactive', '--no-connect', '--no-git'], {
      env: home.env,
      cwd: home.cwd,
    });
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    assert.ok(existsSync(path.join(home.cwd, 'a-long-folder-name', 'foliwake.config.json')));
  });
});

// The stop of `foliwake preview` and `foliwake publish`, through the real commands, before pages that name a draft
// picture the media catalog does not have as it is here; the flag that goes on; that a project without drafts asks
// nothing more. And that no draft is ever sent: not with the pages, not with the code, nor counted as changed code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { assetNamesIn } from '../packages/cli/dist/unsent-drafts.js';
import * as answers from './fixtures/cli-answers.js';
import { writeFiles } from './helpers/asset-project.js';
import { cliHome, runCli } from './helpers/cli.js';
import { fakeCatalog } from './helpers/fake-catalog.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';
import { sha256Of } from './helpers/fake-files-api.js';
import { COMMIT, REVIEWED, SITE, fakeReleaseCore } from './helpers/fake-release-core.js';

const DRAFTS = '.foliwake/drafts';
const png = (seed) => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(500, seed)]);
const page = (id, text = '') => `---\nid: ${id}\n---\n\n# ${id}\n\n${text}\n`;
const RELEASE = `sr_${'1'.repeat(32)}`;
const UNAVAILABLE = { code: 'UNAVAILABLE', message: 'Try again.', category: 'unavailable', retryable: true };

describe('the names in the text of a page', () => {
  const TEXTS = [
    ['![An arm](asset:signs/left-arm)', ['signs/left-arm']],
    ['![x][arm]\n\n[arm]: <asset:signs/left-arm> "t"', ['signs/left-arm']],
    ['---\nid: a\nimage: asset:covers/a--b\n---', ['covers/a--b']],
    ['```steps\nsteps:\n  - image: { src: "asset:x_1" }\n```', ['x_1']],
    ['See asset:signs/left-arm.', ['signs/left-arm']],
    ['![x](asset:signs/left\\_arm)', ['signs/left', 'signs/left_arm']],
    ['![x](asset:~as_00000000000000000001) ![y](image.png)', []],
  ];
  for (const [text, names] of TEXTS) {
    test(JSON.stringify(text), () => assert.deepEqual([...new Set(assetNamesIn(text))], names));
  }
});

describe('drafts before a preview and a publication', { timeout: 300_000 }, () => {
  let server;
  let home;
  let env;
  let catalog;
  let release;
  let pushes;
  let bundles;
  before(async () => {
    const operation = (kind) => ({ ...answers.operation(kind, { siteRelease: RELEASE, diagnostics: [] }), id: kind });
    const source = { id: 'content', plugin: 'cli-push', selected: null };
    const ofRelease = (group, name) => (input) => release.core[group][name](input);
    const handlers = {
      'media.resolve': (input) => {
        const { status, body } = catalog.call('media.resolve', input);
        if (status === 200) return body.result.data;
        throw { coreError: body.error.data.coreError, status };
      },
      'sources.list': (input) => release?.core.sources.list(input) ?? { site: SITE, sources: [source] },
      'sources.push': ({ files }) => {
        pushes.push(files.map((file) => file.path));
        return operation('sync');
      },
      'sites.status': (input) => release?.core.sites.status(input) ?? answers.siteStatus,
      'sites.access': (input) => release.core.sites.access(input),
      'sites.list': () => answers.sitesList,
      'channels.preview': ({ code }) => {
        bundles.push(code.bundle);
        return operation('preview');
      },
      'operations.wait': (input) => release?.core.operations.wait(input) ?? operation(input.id),
      'channels.changes': ofRelease('channels', 'changes'),
      'channels.publish': ofRelease('channels', 'publish'),
      'migration.prepare': ofRelease('migration', 'prepare'),
      'migration.commit': ofRelease('migration', 'commit'),
    };
    server = await startFakeCoreServer({ handlers });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: server.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  after(async () => {
    await server?.close();
    await home?.cleanup();
  });
  beforeEach(() => {
    catalog = fakeCatalog(() => new Map());
    release = null;
    pushes = [];
    bundles = [];
    server.requests.length = 0;
  });

  const git = (cwd, args) => {
    const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.com'];
    return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' });
  };

  /** A linked project with its code committed and `files` beside it, whose last preview is the reviewed one. */
  async function project(files) {
    const cwd = await mkdtemp(path.join(home.root, 'site-'));
    const link = { server: server.origin, site: SITE, org: 'acme-org' };
    const last = { server: server.origin, site: SITE, siteRelease: REVIEWED, commit: COMMIT, at: '' };
    await writeFiles(cwd, {
      'styles.css': 'body{}\n',
      '.foliwake/connection.json': JSON.stringify(link),
      '.foliwake/last-preview.json': JSON.stringify(last),
      ...files,
    });
    git(cwd, ['init', '--quiet']);
    git(cwd, ['add', 'styles.css']);
    git(cwd, ['commit', '--quiet', '-m', 'code']);
    return cwd;
  }
  const foliwake = (cwd, ...args) => runCli(args, { env, cwd });
  const asked = () => catalog.requests.map(({ input }) => input.names);
  const inCatalog = (name, bytes) => catalog.put(name, [{ sha256: sha256Of(bytes), ext: 'png' }]);

  describe('preview', () => {
    // [what, the page's text, the drafts, whether it stops, what stderr says]
    const CASES = [
      ['a new draft', 'asset:signs/arm', { 'signs/arm.png': png(2) }, true, /signs\/arm: new/],
      ['a different one', 'asset:known', { 'known.png': png(2) }, true, /known: different/],
      ['a sent one', 'asset:known', { 'known.png': png(1) }, false],
      ['one that no page names', 'asset:known', { 'other.png': png(2), 'known-2.png': png(3) }, false],
      ['an invalid one', 'asset:known', { 'Known.png': png(1) }, true, /known: invalid[\s\S]*Rename it to/],
      ['an invalid one no page names', 'asset:known', { 'Other.png': png(1) }, false],
    ];
    for (const [what, text, drafts, stops, says] of CASES) {
      test(`${what}: ${stops ? 'stops before anything is sent' : 'goes on'}`, async () => {
        inCatalog('known', png(1));
        const files = Object.entries(drafts).map(([file, bytes]) => [`${DRAFTS}/${file}`, bytes]);
        const cwd = await project({ 'content/a.md': page('a', `![x](${text})`), ...Object.fromEntries(files) });
        const run = await foliwake(cwd, 'preview', '--json');
        assert.equal(run.code, stops ? 1 : 0, run.stderr);
        assert.equal(pushes.length, stops ? 0 : 1);
        if (!stops) return assert.doesNotMatch(run.stderr, /draft/);
        assert.match(run.stderr, says);
        assert.match(run.stderr, /Nothing was sent\. .*--ignore-drafts\./);
        assert.equal(run.json.problems[0].code, 'PREVIEW_REFUSED');
        assert.match(run.json.problems[0].message, says);
      });
    }

    test('only the named ones are listed, each with the command that sends it', async () => {
      const files = { 'content/a.md': page('a', '![x](asset:one)'), 'content/b/b.md': page('b', '![x](asset:two)') };
      const drafts = Object.fromEntries(['one', 'two', 'three'].map((name, at) => [`${DRAFTS}/${name}.png`, png(at)]));
      const run = await foliwake(await project({ ...files, ...drafts }), 'preview');
      const commands = run.stderr.match(/foliwake asset add .*/g);
      assert.deepEqual(
        commands,
        ['one', 'two'].map((name) => `foliwake asset add ${DRAFTS}/${name}.png --as ${name} --update`),
      );
      assert.deepEqual(asked(), [['one', 'two']]);
    });

    test('--ignore-drafts goes on and asks nothing of the catalog; the draft is not sent', async () => {
      const cwd = await project({ 'content/a.md': page('a', '![x](asset:one)'), [`${DRAFTS}/one.png`]: png(1) });
      const run = await foliwake(cwd, 'preview', '--ignore-drafts');
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual([pushes, asked()], [[['a.md']], []]);
    });

    test('no answer of the catalog stops too, with the reason', async () => {
      catalog.intercept = () => UNAVAILABLE;
      const cwd = await project({ 'content/a.md': page('a', '![x](asset:one)'), [`${DRAFTS}/one.png`]: png(1) });
      const run = await foliwake(cwd, 'preview');
      assert.equal(run.code, 1);
      assert.match(run.stderr, /one: not verified[\s\S]*gave no answer: UNAVAILABLE: Try again/);
      assert.deepEqual(pushes, []);
    });

    test('a project without drafts, or whose pages name none: nothing asked, nothing said', async () => {
      for (const more of [{}, { [`${DRAFTS}/one.png`]: png(1) }, { [`${DRAFTS}/notes.txt`]: 'x' }]) {
        const run = await foliwake(await project({ 'content/a.md': page('a'), ...more }), 'preview');
        assert.equal(run.code, 0, run.stderr);
        assert.doesNotMatch(run.stdout + run.stderr, /draft/i);
      }
      const missing = await project({ 'content/a.md': page('a', '![x](asset:nowhere)') });
      assert.equal((await foliwake(missing, 'preview')).code, 0);
      assert.deepEqual(asked(), []);
    });
  });

  describe('publish', () => {
    const LIVE = { home: 'old home', notes: 'old notes' };
    const EDITED = { home: 'new home', notes: 'new notes' };
    const files = {
      'content/home.md': page('home', '![x](asset:one)'),
      'content/notes.md': page('notes'),
      [`${DRAFTS}/one.png`]: png(1),
    };
    const start = (newCode) => (release = fakeReleaseCore({ live: LIVE, sources: EDITED, newCode }));

    // [what, whether the preview has new code, the arguments, whether it stops]
    const CASES = [
      ['every changed page', false, [], true],
      ['the page that names the draft', false, ['content/home.md'], true],
      ['another page', false, ['content/notes.md'], false],
      ['every page with new code', true, ['--with-code'], true],
      ['every page and the flag', false, ['--ignore-drafts'], false],
      ['new code and the flag', true, ['--with-code', '--ignore-drafts'], false],
    ];
    for (const [what, newCode, args, stops] of CASES) {
      test(`${what}: ${stops ? 'stops, live stays as it is' : 'goes on'}`, async () => {
        start(newCode);
        const run = await foliwake(await project(files), 'publish', ...args, '--yes', '--json');
        assert.equal(run.json.outcome, stops ? 'refused' : 'published', run.stderr);
        assert.equal(run.code, stops ? 1 : 0);
        if (!stops) return;
        assert.deepEqual(release.writes(), []);
        const said = run.json.messages.join('\n');
        assert.match(said, /one: new[\s\S]*foliwake asset add .*[\s\S]*Nothing was published\. .*--ignore-drafts/);
      });
    }

    test('a page whose id cannot be read counts, whichever pages are chosen', async () => {
      start(false);
      const unread = { ...files, 'content/home.md': page('home'), 'content/x.md': '![x](asset:one)\n' };
      const run = await foliwake(await project(unread), 'publish', 'content/notes.md', '--yes');
      assert.equal(run.code, 1, run.stdout);
      assert.match(run.stderr, /one: new/);
    });

    test('a folder without content/ publishes its preview as before', async () => {
      start(false);
      const run = await foliwake(await project({ [`${DRAFTS}/one.png`]: png(1) }), 'publish', '--yes');
      assert.equal(run.code, 0, run.stderr);
    });
  });

  describe('drafts are never sent', () => {
    const SECRET = png(7);
    const files = { 'content/a.md': page('a'), [`${DRAFTS}/one.png`]: SECRET };

    /** The files of the commit that a preview sent. */
    async function sentCode() {
      const root = await mkdtemp(path.join(home.root, 'sent-'));
      await writeFile(path.join(root, 'code.bundle'), Buffer.from(bundles.at(-1), 'base64'));
      git(root, ['clone', '--quiet', '--bare', 'code.bundle', 'code.git']);
      return git(path.join(root, 'code.git'), ['ls-tree', '-r', '--name-only', 'HEAD']).trim().split('\n');
    }

    test('a preview sends neither the draft nor its bytes, and does not call it changed code', async () => {
      const cwd = await project(files);
      const run = await foliwake(cwd, 'preview');
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual([pushes, await sentCode()], [[['a.md']], ['styles.css']]);
    });

    test('a draft added to Git and changed is no uncommitted code', async () => {
      const cwd = await project(files);
      git(cwd, ['add', '--force', DRAFTS]);
      await writeFiles(cwd, { [`${DRAFTS}/one.png`]: png(8) });
      const run = await foliwake(cwd, 'preview');
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(await sentCode(), ['styles.css']);
      await writeFiles(cwd, { 'styles.css': 'body{color:red}\n' });
      assert.match((await foliwake(cwd, 'preview')).stderr, /uncommitted changes/);
    });

    for (const command of [['preview'], ['site', 'create', 'my-new-site']]) {
      test(`${command.join(' ')} refuses a commit that holds drafts`, async () => {
        const cwd = await project(files);
        git(cwd, ['add', '--force', DRAFTS]);
        git(cwd, ['commit', '--quiet', '-m', 'drafts']);
        const run = await foliwake(cwd, ...command);
        assert.equal(run.code, 1, run.stdout);
        assert.match(run.stderr, /holds draft pictures .*git rm -r --cached \.foliwake\/drafts/);
        assert.deepEqual([pushes, bundles], [[], []]);
        assert.equal(server.rpcCalls('sites.create').length, 0);
      });
    }
  });
});

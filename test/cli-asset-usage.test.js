// `foliwake asset usage` and the check before a picture that several pages show is replaced: the pages of the server
// and the working files the engine reads (fixtures/engine-cli.mjs) as one answer, what is said of everything that was
// not looked at, and that nothing is sent or changed without a yes.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ReplaceGuard } from '../packages/cli/dist/media/replace-guard.js';
import { assetHome } from './helpers/asset-project.js';
import { typeInto } from './helpers/batch-project.js';
import { runCli } from './helpers/cli.js';
import { SITE, sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { png } from './helpers/pictures.js';

const ENGINE_BIN = fileURLToPath(new URL('./fixtures/engine-cli.mjs', import.meta.url));
const [ONE, TWO] = [1, 2].map(png);
const fileOf = (bytes) => ({ sha256: sha256Of(bytes), ext: 'png' });

const at = (name, file, line, id) => ({ name, file, line, page: { id, path: id && `/${id}` } });

describe('where a picture is used', { timeout: 300_000 }, () => {
  let api;
  let home;
  let project;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
    project = await home.folder({ 'new.png': TWO, 'content/signs/arm.png': TWO });
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(() => {
    api.reset();
    api.state.stored.set(`${sha256Of(ONE)}.png`, ONE);
    catalog().put('signs/arm', [fileOf(ONE)], { aliases: ['signs/old'] });
  });

  const catalog = () => api.state.catalog;
  const item = () => catalog().find('signs/arm');
  const show = (...pages) => (catalog().shown['signs/arm'] = pages);
  const uploads = () => api.state.requests.filter((request) => /^PUT /.test(request)).length;

  /** With the engine on this computer, whose working files name `named`; undefined: an engine that cannot say. */
  const withEngine = (args, named, { cwd = project.cwd, env = {} } = {}) => {
    const working = named === undefined ? {} : { FAKE_NAMED: JSON.stringify(named) };
    return runCli(['asset', ...args], { cwd, env: { ...home.env, ...working, ...env }, bin: ENGINE_BIN });
  };

  const NOWHERE = { pages: 0, complete: true };
  const short = ({ json: { pages, complete } }) => ({ pages, complete });

  describe('asset usage', () => {
    test('the text: one count, then live, preview and working files, former names and ~<id> too', async () => {
      show({ id: 'a', title: 'Signals', live: true, preview: true }, { id: 'foot', shared: 'footer', preview: [1] });
      const named = [
        at('signs/arm', 'content/a.md', 9, 'a'),
        at('signs/old', 'content/b.md', 4, 'b'),
        at(`~${item().id}`, 'content/b.md', 7, 'b'),
        at('signs/other', 'content/c.md', 2, 'c'),
      ];
      const run = await withEngine(['usage', 'signs/old'], { named });
      assert.equal(run.code, 0, run.stderr);
      const expected = [
        'asset:signs/arm is used on 3 pages.',
        'Former names, which count too: signs/old',
        '',
        'On site docs: live 1 page, preview 2 pages',
        '  /a  Signals  (live v1; preview v1)',
        "  /foot  the site's footer, which other pages show  (preview v1)",
        '',
        'In the working files here (5 pages read):',
        '  content/a.md:9  /a',
        '  content/b.md:4  /b, as asset:signs/old',
        `  content/b.md:7  /b, as asset:~${item().id}`,
        '',
      ];
      assert.equal(run.stdout, expected.join('\n'));
    });

    test('a page is named as each channel has it, and once when both agree', async () => {
      const header = { path: '/h', shared: 'header' };
      show(
        { id: 'a', title: 'Moved', live: true, preview: true, liveAs: { path: '/old' } },
        { id: 'b', title: 'Part', live: true, preview: true, previewAs: header },
        { id: 'c', title: 'Same', live: true, preview: true },
        { id: 'd', title: 'Of the preview', live: true, liveAs: { path: '/before' } },
      );
      const { stdout } = await withEngine(['usage', 'signs/arm'], { named: [] });
      assert.ok(stdout.includes('\n  /old  (live v1); /a  Moved  (preview v1)\n'), stdout);
      const part = "/h  the site's header, which other pages show  (preview v1)";
      assert.ok(stdout.includes(`\n  /b  (live v1); ${part}\n`), stdout);
      assert.ok(stdout.includes('\n  /c  Same  (live v1; preview v1)\n'), stdout);
      assert.ok(stdout.includes('\n  /before  (live v1)\n'), stdout);
    });

    test('--json: a stable shape', async () => {
      show({ id: 'a', live: true });
      const elsewhere = [{ source: 'drive', plugin: 'google-docs' }];
      const run = await withEngine(['usage', 'asset:signs/arm', '--json'], {
        ...{ named: [at('signs/arm', 'b.md', 4, null)], elsewhere },
      });
      const { site, working, ...answer } = run.json;
      const { id } = item();
      const told = { id, path: 'signs/arm', kind: 'image', aliases: ['signs/old'], current: 1, state: 'active' };
      assert.deepEqual(answer, { name: 'signs/arm', item: told, pages: 2, complete: false });
      assert.deepEqual(Object.keys(site), ['state', 'live', 'preview', 'total', 'pages']);
      assert.deepEqual([site.state, site.total, site.pages[0].path], ['told', 1, '/a']);
      const use = { file: 'b.md', line: 4, page: { id: null, path: null }, as: 'signs/arm' };
      assert.deepEqual(working, { state: 'read', looked: 5, uses: [use], unread: [], elsewhere, unproven: null });
    });

    test('no page at all, when everything was looked at', async () => {
      const run = await withEngine(['usage', 'signs/arm'], {});
      assert.equal(run.code, 0, run.stderr);
      assert.match(run.stdout, /^No page uses asset:signs\/arm\.$/m);
      assert.deepEqual(short(await withEngine(['usage', 'signs/arm', '--json'], {})), NOWHERE);
    });

    test('without the engine the working files are said not to be looked at; --content needs it', async () => {
      const run = await project.asset(['usage', 'signs/arm']);
      assert.equal(run.code, 0, run.stderr);
      assert.match(run.stdout, /^No page .* was found, but not everything was looked at\.$/m);
      assert.match(run.stdout, /^Working files were not looked at: only the Foliwake engine reads them/m);
      const { json } = await project.asset(['usage', 'signs/arm', '--json']);
      assert.deepEqual([json.complete, json.working.state, json.working.reason], [false, 'unread', 'no-engine']);
      const refused = await project.asset(['usage', 'signs/arm', '--content', 'content']);
      assert.deepEqual([refused.code, /--content needs the Foliwake engine/.test(refused.stderr)], [2, true]);
    });

    // [what, the names the engine gives, the reason, the exit code]
    const UNREAD = [
      ['an engine that is older', undefined, 'older-engine', 0],
      ['no project here', { refuses: 'CONFIG_REQUIRED' }, 'no-project', 0],
      ['a project that is refused', { refuses: 'CONFIG_UNTRUSTED' }, 'failed', 1],
    ];
    for (const [what, named, reason, code] of UNREAD) {
      test(`${what}: said, and never "no page"`, async () => {
        const run = await withEngine(['usage', 'signs/arm', '--json'], named);
        assert.deepEqual([run.json.working.reason, run.json.complete, run.code], [reason, false, code]);
        const text = await withEngine(['usage', 'signs/arm'], named);
        assert.match(text.stdout, /not everything was looked at[^]*Working files were not looked at: /);
      });
    }

    test('pages and sources that were not read are named', async () => {
      const unread = [{ file: 'x.md', line: null, why: 'The file is not valid UTF-8.' }];
      const elsewhere = [{ source: 'drive', plugin: 'google-docs' }];
      const { stdout } = await withEngine(['usage', 'signs/arm'], { unread, elsewhere });
      assert.match(stdout, /not everything was looked at/);
      assert.match(stdout, /since its pages are not files here: source drive \(google-docs\)\./);
      assert.match(stdout, /may use the picture too:\n  x\.md  The file is not valid UTF-8\./);
    });

    const named = [at('signs/arm', 'content/a.md', 9, 'a'), at('signs/old', 'content/b.md', 4, 'b')];
    test('another site than the folder is linked to: the project that is read has to be of it', async () => {
      const link = { server: 'https://other.example', site: SITE, org: 'acme' };
      const other = await home.folder({ '.foliwake/connection.json': JSON.stringify(link) }, { linked: false });
      const args = ['usage', 'signs/arm', '--server', api.origin, '--json'];
      for (const more of [[], ['--content', 'x']]) {
        const { json } = await withEngine([...args, ...more], { named }, { cwd: other.cwd });
        assert.deepEqual([json.working.unproven.reason, json.pages, json.complete], ['other-site', 2, false]);
      }
      const text = await withEngine(args.slice(0, -1), { named }, { cwd: other.cwd });
      assert.match(text.stdout, /^asset:signs\/arm is used on at least 2 pages\.$/m);
      assert.match(text.stdout, /^ {2}content\/a\.md:9 {2}\/a {2}\(not proven to be of this site\)$/m);
      assert.match(
        text.stdout,
        /^The working files here are not proven to be of this site: .* docs on https:\/\/other/m,
      );
      const own = await home.folder({ 'foliwake.config.json': '{}' });
      const config = `${own.cwd}/foliwake.config.json`;
      const meant = await withEngine([...args, '--config', config, '--content', 'x'], {}, { cwd: other.cwd });
      assert.deepEqual([meant.json.working.unproven, meant.json.complete], [null, true]);
      const asked = JSON.stringify({ config, content: 'x', site: SITE });
      assert.ok(meant.stderr.includes(`local: namedPictures ${asked}`), meant.stderr);
    });

    test('a server that gives no answer: exit 1, the working files are told all the same', async () => {
      catalog().intercept = () => ({ code: 'ROLE_FORBIDS', category: 'forbidden', message: 'No.', retryable: false });
      const run = await withEngine(['usage', 'signs/arm', '--json'], { named });
      assert.deepEqual([run.code, run.json.item, run.json.complete, run.json.pages], [1, null, false, 1]);
      assert.deepEqual([run.json.site.state, run.json.site.code], ['untold', 'ROLE_FORBIDS']);
      const text = await withEngine(['usage', 'signs/arm'], { named });
      assert.match(text.stdout, /^asset:signs\/arm is used on at least 1 page\.$/m);
      assert.match(text.stdout, /The pages of the site are not known: .*\nIts other names are not known either/);
    });

    test('without a link or a sign-in the working files are read, and why nobody was asked is said', async () => {
      const alone = await home.folder({}, { linked: false });
      const run = await withEngine(['usage', 'signs/arm', '--json'], { named }, { cwd: alone.cwd });
      assert.deepEqual([run.code, run.json.site.state, run.json.pages], [1, 'untold', 1]);
      assert.match(run.json.site.problem, /Name the site/);
      const signedOut = await withEngine(['usage', 'signs/arm', '--json'], { named }, { env: { FOLIWAKE_TOKEN: '' } });
      assert.match(signedOut.json.site.problem, /not signed in/);
    });

    test('an older server knows the picture and not its pages', async () => {
      const code = 'PROCEDURE_UNKNOWN';
      const older = { code, category: 'not_found', message: 'Unknown.', retryable: false };
      catalog().intercept = (name) => (name === 'media.uses' ? older : undefined);
      const run = await withEngine(['usage', 'signs/arm', '--json'], { named });
      assert.deepEqual([run.code, run.json.item.path, run.json.pages], [1, 'signs/arm', 2]);
      assert.match(run.json.site.problem, /cannot say which pages show a picture: .* older/);
    });

    test('a name the catalog does not have: exit 1, and the files that use it', async () => {
      const draft = { named: [at('signs/new', 'content/a.md', 3, 'a')] };
      const run = await withEngine(['usage', 'signs/new'], draft);
      assert.equal(run.code, 1);
      assert.match(run.stdout, /^The media catalog of site docs has nothing named signs\/new\.$/m);
      assert.match(run.stdout, /^ {2}content\/a\.md:3 {2}\/a$/m);
    });

    test('more pages than the server names: counted, and no page here is counted twice', async () => {
      show({ id: 'a', live: true }, { id: 'b', live: true }, { id: 'c', live: true });
      catalog().usesMax = 1;
      const run = await withEngine(['usage', 'signs/arm'], { named });
      assert.match(run.stdout, /used on at least 3 pages[^]*and 2 more, which the server does not name/);
    });
  });

  describe('a picture that several pages show is not replaced unnoticed', () => {
    const REPLACE = ['add', 'new.png', '--as', 'signs/arm', '--update'];
    const TWO_PAGES = [
      { id: 'a', title: 'Signals', live: true, preview: true },
      { id: 'b', preview: true },
    ];
    const versions = () => item().versions.length;

    test('refused without a terminal: the pages, the flag and the way to change one; nothing is sent', async () => {
      show(...TWO_PAGES);
      const run = await withEngine(REPLACE, {});
      assert.deepEqual([run.code, versions(), uploads()], [1, 1, 0]);
      assert.match(run.stderr, /signs\/arm is used on 2 pages:\n {2}\/a {2}Signals .*\n {2}\/b /);
      assert.match(run.stderr, /Error: new\.png: signs\/arm is used on 2 pages, .*--all-pages.*--as <new name>/);
      const { json } = await withEngine([...REPLACE, '--json'], {});
      const [failed] = json.failed;
      assert.deepEqual([failed.code, failed.usage.pages, failed.usage.site.total], ['PICTURE_SHARED', 2, 2]);
    });

    test('--all-pages replaces it, and still says where; it needs --update', async () => {
      show(...TWO_PAGES);
      const run = await withEngine([...REPLACE, '--all-pages'], {});
      assert.deepEqual([run.code, versions()], [0, 2], run.stderr);
      assert.match(run.stderr, /signs\/arm is used on 2 pages:/);
      const alone = await withEngine(['add', 'new.png', '--as', 'signs/arm', '--all-pages'], {});
      assert.equal(alone.code, 2);
    });

    describe('a use in working files that are not proven to be of the site stops it all the same', () => {
      const second = { named: [at('signs/old', 'content/new.md', 4, 'new')] };
      const target = ['--site', SITE, '--server'];
      const ways = { 'add --update': REPLACE, 'push --images --update': ['push', 'content', '--images', '--update'] };
      let cwds;
      before(async () => {
        const files = { 'new.png': TWO, 'content/signs/arm.png': TWO };
        const link = (server, site) => ({ '.foliwake/connection.json': JSON.stringify({ server, site, org: 'acme' }) });
        const make = async (more) => (await home.folder({ ...files, ...more }, { linked: false })).cwd;
        cwds = {
          'no link': await make({}),
          'another site': await make(link(api.origin, 'shop')),
          'a link nobody can read': await make(link('https://bad host', SITE)),
        };
      });
      for (const [way, args] of Object.entries(ways)) {
        for (const what of ['no link', 'another site', 'a link nobody can read']) {
          test(`${way}, ${what}: without a terminal, with --json, and after a no`, async () => {
            show(TWO_PAGES[0]);
            const cwd = cwds[what];
            const words = [...args, ...target, api.origin];
            const run = await withEngine(words, second, { cwd });
            assert.deepEqual([run.code, versions(), uploads()], [1, 1, 0], run.stderr);
            assert.match(
              run.stderr,
              /used on at least 2 pages:[^]*new\.md:4 .*signs\/old {2}\(not proven to be of this site\)/,
            );
            assert.match(run.stderr, /^The working files here are not proven to be of this site: /m);
            const { json, code } = await withEngine([...words, '--json'], second, { cwd });
            const [failed] = json.failed ?? json.pictures.failed;
            assert.deepEqual([code, failed.code, failed.usage.pages], [1, 'PICTURE_SHARED', 2]);
            assert.deepEqual([versions(), uploads()], [1, 0]);
            const env = { ...home.env, FAKE_NAMED: JSON.stringify(second) };
            const declined = await typeInto(['asset', ...words], { cwd, env }, 'n', 'on every page');
            assert.match(declined.stdout, /Replace the picture on every page that shows it\?/);
            assert.deepEqual([declined.code, versions(), uploads()], [1, 1, 0], declined.stderr);
          });
        }
      }

      test('an engine that cannot say whose files it reads', async () => {
        show(TWO_PAGES[0]);
        const run = await withEngine(REPLACE, { ...second, noProjects: true });
        assert.deepEqual([run.code, versions(), uploads()], [1, 1, 0], run.stderr);
      });
    });

    test('a working file that is not on the site yet counts; by a former name too', async () => {
      show(TWO_PAGES[0]);
      const run = await withEngine(REPLACE, { named: [at('signs/old', 'content/new.md', 4, 'new')] });
      assert.deepEqual([run.code, versions()], [1, 1]);
      assert.match(run.stderr, /used on 2 pages:[^]*content\/new\.md:4 {2}\/new, as asset:signs\/old/);
    });

    test('one page, or none: replaced as before; the page here is the page there', async () => {
      for (const pages of [[TWO_PAGES[0]], []]) {
        api.reset();
        catalog().put('signs/arm', [fileOf(ONE)]);
        show(...pages);
        const run = await withEngine(REPLACE, { named: [at('signs/arm', 'content/a.md', 9, 'a')] });
        assert.deepEqual([run.code, versions()], [0, 2], run.stderr);
        assert.doesNotMatch(run.stderr, /used on/);
      }
    });

    test('a header is on many pages, so one is enough', async () => {
      show({ id: 'head', shared: 'header', live: true });
      const run = await withEngine(REPLACE, {});
      assert.deepEqual([run.code, versions()], [1, 1]);
      assert.match(run.stderr, /the site's header, which other pages show/);
    });

    test('not knowing the pages is not "one page"', async () => {
      const forbidden = { code: 'ROLE_FORBIDS', category: 'forbidden', message: 'No.', retryable: false };
      catalog().intercept = (name) => (name === 'media.uses' ? forbidden : undefined);
      const run = await withEngine([...REPLACE, '--json'], {});
      assert.deepEqual([run.code, versions(), run.json.failed[0].code], [1, 1, 'PICTURE_USE_UNKNOWN']);
      assert.match(run.stderr, /It is not known which pages show signs\/arm: .*ROLE_FORBIDS/);
      assert.equal((await withEngine([...REPLACE, '--all-pages'], {})).code, 0);
    });

    test('without the engine it goes by the server, and says what was not looked at', async () => {
      show(TWO_PAGES[0]);
      const run = await project.asset(REPLACE);
      assert.deepEqual([run.code, versions()], [0, 2], run.stderr);
      assert.match(run.stderr, /Working files were not looked at: /);
    });

    test('a header of the preview that shows it only as a live page of its own is one page', async () => {
      show({ id: 'a', shared: 'header', live: true, liveAs: { shared: null } });
      const run = await withEngine(REPLACE, {});
      assert.deepEqual([run.code, versions()], [0, 2], run.stderr);
    });

    test('push --images --update goes the same way, and reads the working files once', async () => {
      show(...TWO_PAGES);
      const args = ['push', 'content', '--images', '--update'];
      const refused = await withEngine(args, {});
      assert.deepEqual([refused.code, versions()], [1, 1]);
      const run = await withEngine([...args, '--all-pages'], {});
      assert.deepEqual([run.code, versions()], [0, 2], run.stderr);
      assert.equal(run.stderr.match(/local: namedPictures/g).length, 1);
    });

    test('the same picture again, and a new name, ask nothing', async () => {
      show(...TWO_PAGES);
      const same = await home.folder({ 'same.png': ONE });
      assert.equal((await same.asset(['add', 'same.png', '--as', 'signs/arm', '--update'])).code, 0);
      assert.equal((await project.asset(['add', 'new.png', '--as', 'signs/arm-2', '--update'])).code, 0);
      assert.ok(!catalog().requests.some(({ name }) => name === 'media.uses'));
    });

    test('in a terminal a person is asked; only a yes replaces', async () => {
      show(...TWO_PAGES);
      const core = {
        media: { uses: async (input) => catalog().call('media.uses', input).body.result.data },
      };
      const asked = { site: SITE, core, files: { origin: api.origin, site: SITE } };
      const questions = [];
      const guard = (answer) =>
        new ReplaceGuard({
          allPages: false,
          confirm: async (question) => (questions.push(question), answer),
          say: () => undefined,
        });
      await guard(true).check(asked, item());
      await assert.rejects(guard(false).check(asked, item()), { code: 'PICTURE_SHARED' });
      assert.deepEqual(questions, Array(2).fill('Replace the picture on every page that shows it?'));
    });
  });
});

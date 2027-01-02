// `foliwake asset drafts` against a fake server: the state of each picture of `.foliwake/drafts/` beside the catalog,
// the command that sends it and the exit code; which file a name means (the cases of the engine's
// test/catalog/local-drafts.test.js); no way through a link; no answer, half an answer, an older server, another link.
// And the note that `preview` and `publish` say of drafts, which never stops them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import AssetAdd from '../packages/cli/dist/commands/asset/add.js';
import { addCommand } from '../packages/cli/dist/media/add-command.js';
import { listDrafts } from '../packages/cli/dist/media/draft-files.js';
import { holdDraft } from '../packages/cli/dist/media/draft-path.js';
import * as answers from './fixtures/cli-answers.js';
import { assetHome } from './helpers/asset-project.js';
import { runCli } from './helpers/cli.js';
import { sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { JPG, png } from './helpers/pictures.js';

const DRAFTS = '.foliwake/drafts';
/** The usual place in `cwd`, as a command there has it without an engine. */
function usualIn(cwd) {
  const guarded = ['.foliwake', DRAFTS].map((shown) => ({ path: path.join(cwd, shown), shown }));
  return { ...guarded[1], guarded, isNamed: false };
}
const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map(png);
const fileOf = (bytes, ext = 'png') => ({ sha256: sha256Of(bytes), ext });
const { Parser } = await import(
  pathToFileURL(createRequire(new URL('../packages/cli/package.json', import.meta.url)).resolve('@oclif/core')).href
);

/** The arguments a shell makes of a command line, after `foliwake asset add`, as the command reads them. */
async function parsed(command) {
  const words = execFileSync('sh', ['-c', `printf '%s\\0' ${command}`], { encoding: 'utf8' }).split('\0');
  assert.deepEqual(words.slice(0, 3), ['foliwake', 'asset', 'add']);
  const { argv, flags } = await Parser.parse(words.slice(3, -1), { flags: AssetAdd.flags, strict: false });
  return { files: argv, flags };
}

describe('the printed command is read as it was meant', () => {
  const CASES = [
    ['a.png', {}],
    ['-photo.png', { alt: "The driver's arm", tags: ['-x', 'y z'] }],
    ['my folder/$a.png', { title: '--new $HOME', alt: '' }],
  ];
  for (const [file, texts] of CASES) {
    test(file, async () => {
      const { files, flags } = await parsed(addCommand(file, 'signs/a', { site: 'docs' }, texts));
      assert.deepEqual(files.map(path.normalize), [file]);
      const { as, update, site, title, alt, tag: tags } = flags;
      assert.deepEqual({ as, update, site }, { as: 'signs/a', update: true, site: 'docs' });
      assert.deepEqual({ title, alt, tags }, { title: undefined, alt: undefined, tags: undefined, ...texts });
    });
  }
});

describe('foliwake asset drafts', { timeout: 300_000 }, () => {
  let api;
  let home;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(() => api.reset());

  const catalog = () => api.state.catalog;
  const questions = () => catalog().requests.map(({ input }) => input);
  /** A linked project with these drafts, by their path below the drafts folder. */
  const project = (drafts, options) => {
    const files = Object.entries(drafts).map(([file, bytes]) => [`${DRAFTS}/${file}`, bytes]);
    return home.folder(Object.fromEntries(files), options);
  };
  async function report(folder, env) {
    const run = await folder.asset(['drafts', '--json'], env);
    assert.ok(run.json, run.stderr);
    const states = run.json.drafts.map(({ file, state }) => [file.slice(DRAFTS.length + 1), state]);
    return { ...run, drafts: run.json.drafts, states: Object.fromEntries(states) };
  }

  const HISTORY = [fileOf(ONE), fileOf(TWO), fileOf(ONE), fileOf(THREE)];
  const UNTOLD = { tellsVersions: false };
  const IN_PART = { historyMax: 2 };
  // [what, the draft, its bytes, the versions in the catalog, more of the catalog, the state, its version]
  const STATES = [
    ['a name the catalog does not have', 'a.png', ONE, null, {}, 'new'],
    ['bytes of no version', 'a.png', FOUR, HISTORY, {}, 'different'],
    ['bytes of the current version', 'a.png', THREE, HISTORY, {}, 'matches', 4],
    ['bytes of an earlier version', 'a.png', TWO, HISTORY, {}, 'matches', 2],
    ['bytes of two earlier versions', 'a.png', ONE, HISTORY, {}, 'matches', 3],
    ['restored, so the current and an earlier one', 'a.png', ONE, HISTORY.slice(0, 3), {}, 'matches', 3],
    ['.JPEG is .jpg', 'a.JPEG', JPG, [fileOf(JPG, 'jpg')], {}, 'matches', 1],
    ['another format', 'a.jpg', JPG, [fileOf(JPG)], {}, 'different'],
    ['other bytes, and not all versions told', 'a.png', FOUR, HISTORY, IN_PART, 'not-verified'],
    ['an earlier version, and not all told', 'a.png', ONE, HISTORY, IN_PART, 'matches', 3],
    ['no versions told', 'a.png', TWO, HISTORY, UNTOLD, 'not-verified'],
    ['no versions told, the current bytes', 'a.png', THREE, HISTORY, UNTOLD, 'matches', 4],
    ['over the limit of the site', 'a.png', ONE, null, { maxBytes: 10 }, 'invalid'],
    ['over the limit, and in the catalog', 'a.png', ONE, [fileOf(ONE)], { maxBytes: 10 }, 'matches', 1],
  ];
  for (const [what, file, bytes, versions, more, state, version] of STATES) {
    test(`${what}: ${state}`, async () => {
      if (versions) catalog().put('a', versions);
      Object.assign(catalog(), more);
      const run = await report(await project({ [file]: bytes }));
      const [draft] = run.drafts;
      assert.deepEqual([draft.name, draft.file, draft.state], ['a', `${DRAFTS}/${file}`, state]);
      assert.equal(draft.version, version);
      assert.equal(run.code, state === 'matches' ? 0 : 1);
      if (state === 'matches' || state === 'invalid') return assert.equal(draft.command, null);
      const { files, flags } = await parsed(draft.command);
      assert.deepEqual([files, flags.as, flags.update], [[draft.file], 'a', true]);
    });
  }

  test('a former name is invalid, also with the same bytes', async () => {
    catalog().put('signs/new', [fileOf(ONE)], { aliases: ['signs/old'] });
    const run = await report(await project({ 'signs/old.png': ONE }));
    assert.deepEqual(run.states, { 'signs/old.png': 'invalid' });
    assert.match(run.drafts[0].says, /former name of signs\/new/);
  });

  test('the name of a picture in the trash is invalid, also with the same bytes', async () => {
    catalog().put('signs/arm', [fileOf(ONE)]);
    catalog().find('signs/arm').state = 'trashed';
    for (const bytes of [ONE, TWO]) {
      const run = await report(await project({ 'signs/arm.png': bytes }));
      assert.deepEqual(run.states, { 'signs/arm.png': 'invalid' });
      assert.match(
        run.drafts[0].says,
        /in the trash: take it out with `foliwake asset restore signs\/arm --site \S+ --server \S+`/,
      );
    }
  });

  test('the text, whose command sends the picture; the draft stays', async () => {
    const folder = await project({ 'signs/left-arm.png': ONE });
    const run = await folder.asset(['drafts']);
    const command = `foliwake asset add ${DRAFTS}/signs/left-arm.png --as signs/left-arm --update`;
    const why = 'asset:signs/left-arm: the media catalog has no such name';
    assert.equal(run.stdout, `${DRAFTS}/signs/left-arm.png: new\n  ${why}\n  ${command}\n`);
    assert.equal((await folder.asset(command.split(' ').slice(2))).code, 0);
    const again = await folder.asset(['drafts']);
    assert.deepEqual([again.code, again.stdout.split('\n')[0]], [0, `${DRAFTS}/signs/left-arm.png: matches version 1`]);
  });

  test('no folder, or no picture in it: said, exit 0, nothing asked, no link needed', async () => {
    for (const files of [{}, { 'notes.txt': 'x', 'a.psd': 'x', '.hidden.png': ONE }]) {
      const run = await (await project(files, { linked: false })).asset(['drafts']);
      assert.deepEqual([run.code, run.stdout, run.stderr], [0, `No draft pictures in ${DRAFTS}.\n`, '']);
    }
    assert.deepEqual(api.state.requests, []);
  });

  /** The files of the folder, the name a page uses, and the file it means; `!`: that file is invalid. */
  const NAMED = {
    'two dashes': [['a--b.png'], 'a--b', 'a--b.png'],
    'a dash at the end': [['a-.png'], 'a-', 'a-.png'],
    'a name that folds to it is another name': [['a--b.png', 'a-.png'], 'a-b', null],
    'the exact file beside other spellings': [['A!b.png', 'a-b.png', 'a b.svgz'], 'a-b', 'a-b.png'],
    'the exact folder beside another spelling': [['Set/p.png', 'set-1/p.png'], 'set-1/p', 'set-1/p.png'],
    'only another spelling': [['A b.png'], 'a-b', '!A b.png'],
    'two exact files beside another spelling': [['a-b.gif', 'a-b.png', 'A b.png'], 'a-b', '!a-b.gif'],
    'a format no page shows beside a picture': [['a.png', 'a.svgz'], 'a', '!a.png'],
    'a drawing beside a picture of pixels': [['a.png', 'a.svg'], 'a', '!a.svg'],
    'no name can be made of it': [['стоп.png'], 'a', null],
  };
  for (const [what, [files, name, means]] of Object.entries(NAMED)) {
    test(`which file a name means: ${what}`, async () => {
      const folder = await project(Object.fromEntries(files.map((file) => [file, ONE])));
      const same = listDrafts(usualIn(folder.cwd)).filter((draft) => draft.name === name);
      const good = same.filter(({ problem }) => problem === null).map(({ file }) => file);
      if (means === null) return assert.deepEqual(same, []);
      const isBad = means.startsWith('!');
      assert.deepEqual(good, isBad ? [] : [`${DRAFTS}/${means}`]);
      if (isBad) assert.ok(same.some(({ file }) => file === `${DRAFTS}/${means.slice(1)}`));
    });
  }

  const at = (folder, ...below) => path.join(folder.cwd, ...below);
  const FILE = `${DRAFTS}/signs/a.png`;
  const linked = (step) => async (folder) => {
    await rename(at(folder, step), at(folder, 'outside'));
    await symlink(at(folder, 'outside'), at(folder, step));
  };
  const replaced = (put) => async (folder) => {
    await rm(at(folder, FILE));
    await put(at(folder, FILE));
  };
  /** What is done after a first good look; why the reading refuses then; what the report says of the draft. */
  const WAYS = {
    'the state folder is a link': [linked('.foliwake'), 'link', /\.foliwake is a link/],
    'the drafts folder is a link': [linked(DRAFTS), 'link', /drafts is a link/],
    'a folder of drafts is a link': [linked(`${DRAFTS}/signs`), 'link', /signs is a link/],
    'the file is a link': [linked(FILE), 'link', /a\.png is a link/],
    'a link to nothing': [replaced((file) => symlink('nowhere', file)), 'link', /a\.png is a link/],
    'a pipe': [replaced((file) => execFileSync('mkfifo', [file])), 'no-file', /not a regular file/],
    'a huge file': [(folder) => truncate(at(folder, FILE), 65 * 1024 ** 2), null, /too large/],
    'an empty file': [replaced((file) => writeFile(file, '')), null, /is empty/],
    'the file is gone': [(folder) => rm(at(folder, FILE)), 'gone', null],
  };
  for (const [what, [change, why, says]] of Object.entries(WAYS)) {
    test(`${what}: neither the listing nor a reading after it goes there`, async () => {
      const folder = await home.folder({ [FILE]: ONE }, { linked: false });
      const drafts = usualIn(folder.cwd);
      const held = await holdDraft(drafts, FILE);
      assert.deepEqual(await held.digest(), { size: ONE.length, sha256: sha256Of(ONE) });
      assert.deepEqual(await held.read(3, ONE.length - 3), ONE.subarray(3));
      await change(folder);
      if (why !== null) await assert.rejects(holdDraft(drafts, FILE), (error) => error.why === why);
      const onTheWay = ['link', 'gone'].includes(why) ? why : 'changed';
      await assert.rejects(held.read(0, 1), (error) => error.why === onTheWay || error.why === 'changed');
      const { drafts: judged } = await report(folder);
      if (says === null) return assert.deepEqual(judged, []);
      assert.deepEqual(
        judged.map(({ state }) => state),
        ['invalid'],
      );
      assert.match(judged[0].says, says);
    });
  }

  test('a linked state folder without drafts claims nothing', async () => {
    const folder = await home.folder({ 'state/x': '' }, { linked: false });
    await symlink('state', at(folder, '.foliwake'));
    assert.deepEqual(listDrafts(usualIn(folder.cwd)), []);
  });

  describe('an answer is whole, or there is none', () => {
    const MANY = Object.fromEntries(Array.from({ length: 210 }, (_, n) => [`n${n}.png`, ONE]));
    const refusal = (code, more = {}) => ({ code, category: 'invalid', retryable: false, message: 'No.', ...more });

    test('many drafts take several requests, each name once', async () => {
      const run = await report(await project(MANY));
      assert.deepEqual(new Set(Object.values(run.states)), new Set(['new']));
      const asked = questions().map(({ names }) => names);
      assert.ok(asked.length > 1 && asked.every((names) => names.length <= 200));
      assert.equal(asked.flat().length, 210);
    });

    test('an older server refuses the word `versions`: asked without it from then on', async () => {
      Object.assign(catalog(), UNTOLD);
      await report(await project(MANY));
      const [first, ...others] = questions().map(({ versions }) => versions);
      assert.equal(first, true);
      assert.ok(others.length > 1 && others.every((versions) => versions === undefined));
    });

    // [what the server does to a request, its number, how many requests there are, the code]
    const FAILURES = {
      'the connection breaks': [() => 'lost', 1, 'SERVER_UNREACHABLE'],
      'a refusal': [() => refusal('ROLE_FORBIDS'), 1, 'ROLE_FORBIDS'],
      'bad input of another kind': [
        () => refusal('INVALID_INPUT', { fields: [{ path: 'names.0', message: 'is not a name' }] }),
        ...[1, 'INVALID_INPUT'],
      ],
      'bad input without details': [() => refusal('INVALID_INPUT'), 2, 'INVALID_INPUT'],
    };
    for (const [what, [failure, requests, code]] of Object.entries(FAILURES)) {
      test(`${what}: not verified, and why; a bad file is told all the same`, async () => {
        catalog().intercept = failure;
        const run = await report(await project({ 'a.png': ONE, 'b.png': '' }));
        assert.deepEqual(run.states, { 'a.png': 'not-verified', 'b.png': 'invalid' });
        assert.deepEqual([run.code, run.json.error.code, questions().length], [1, code, requests]);
        assert.match(run.stderr, new RegExp(`Error: .*${code}`));
      });
    }

    test('a name that is not answered for: nothing of the answer counts', async () => {
      catalog().put('a', [fileOf(ONE)]);
      const told = catalog().call('media.resolve', { site: 'docs', names: ['a'], versions: true });
      api.state.intercept = (request) => (request.includes('media.resolve') ? told : undefined);
      const run = await report(await project({ 'a.png': ONE, 'b.png': ONE }));
      assert.deepEqual(run.states, { 'a.png': 'not-verified', 'b.png': 'not-verified' });
      assert.match(run.json.error.problem, /did not answer for every name/);
    });

    test('a link that changes between two requests: nothing of the answer counts', async () => {
      const folder = await project(MANY);
      catalog().intercept = () => {
        const link = JSON.stringify({ server: api.origin, site: 'other', org: 'acme' });
        execFileSync('sh', ['-c', `printf '%s' '${link}' > .foliwake/connection.json`], { cwd: folder.cwd });
      };
      const run = await report(folder);
      assert.deepEqual(new Set(Object.values(run.states)), new Set(['not-verified']));
      assert.match(run.json.error.problem, /link or the sign-in changed/);
      assert.equal(questions().length, 1);
    });

    for (const [what, options, env, why] of [
      ['a link', { linked: false }, {}, /Name the site/],
      ['a sign-in', {}, { FOLIWAKE_TOKEN: '' }, /not signed in/],
    ]) {
      test(`without ${what} the files are judged, and one line says why nothing was asked`, async () => {
        const run = await report(await project({ 'a.png': ONE, 'b.png': '' }, options), env);
        assert.deepEqual(run.states, { 'a.png': 'not-verified', 'b.png': 'invalid' });
        assert.equal(run.code, 1);
        assert.match(run.json.error.problem, why);
        assert.deepEqual(api.state.requests, []);
      });
    }
  });

  describe('the note of preview and publish', () => {
    const RELEASE = `sr_${'1'.repeat(32)}`;
    const done = (kind) => ({ ...answers.operation(kind, { siteRelease: RELEASE, diagnostics: [] }), id: kind });
    const CORE = {
      'sources.list': { sources: [{ id: 'content', plugin: 'cli-push', selected: null }] },
      'sources.push': done('sync'),
      'sites.list': answers.sitesList,
      'channels.preview': done('preview'),
      'channels.changes': { pages: [], onlyLive: [] },
      'operations.wait': done('preview'),
    };
    /** Core for the two commands; `resolve`: what happens to a question to the catalog. */
    const serve = (resolve = () => undefined) => {
      api.state.live = { site_release: 'sr_0', code_release: 'cd_0', generation: 1 };
      api.state.intercept = (request) => {
        const data = CORE[request.split('/').at(-1)];
        return data ? { status: 200, body: { result: { data } } } : request.includes('resolve') ? resolve() : undefined;
      };
    };
    async function runIn(drafts, ...args) {
      const files = Object.fromEntries(Object.entries(drafts).map(([file, bytes]) => [`${DRAFTS}/${file}`, bytes]));
      const page = { 'content/a.md': '---\nid: a\n---\n\n# A\n', 'styles.css': 'body{}\n' };
      const folder = await home.folder({ ...page, ...files }, { git: true });
      const git = (...more) =>
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...more], { cwd: folder.cwd });
      git('add', 'styles.css');
      git('commit', '--quiet', '-m', 'code');
      return runCli(args, { cwd: folder.cwd, env: home.env });
    }
    const PREVIEW = ['preview'];
    const PUBLISH = ['publish', '--yes', '--expect', RELEASE];
    const FIVE = { 'a.png': ONE, 'b.png': TWO, 'c.png': '', 'd.png': THREE, 'known.png': FOUR };

    for (const args of [PREVIEW, PUBLISH, [...PREVIEW, '--json'], [...PUBLISH, '--json']]) {
      test(`${args.join(' ')}: one line on stderr, the command goes on`, async () => {
        serve();
        catalog().put('known', [fileOf(FOUR)]);
        const run = await runIn(FIVE, ...args);
        assert.equal(run.code, 0, run.stderr);
        const notes = run.stderr.split('\n').filter((line) => /draft/.test(line));
        assert.deepEqual(notes, [
          'Note: 4 draft picture(s) not in the media catalog as here, or not verified: a, b, c and 1 more. ' +
            'See `foliwake asset drafts`.',
        ]);
        if (args.includes('--json')) assert.ok(run.json, run.stdout);
      });

      test(`${args.join(' ')}: a catalog that never answers holds it up for a moment only`, async () => {
        serve(() => 'hold');
        const started = Date.now();
        const run = await runIn({ 'a.png': ONE }, ...args);
        assert.equal(run.code, 0, run.stderr);
        assert.match(run.stderr, /Note: 1 draft picture/);
        assert.ok(Date.now() - started < 30_000, 'the command ended by itself');
      });
    }

    test('no drafts folder, or every draft in the catalog: not a word; without drafts nothing is asked', async () => {
      serve();
      catalog().put('known', [fileOf(FOUR)]);
      for (const args of [PREVIEW, PUBLISH]) {
        assert.doesNotMatch((await runIn({}, ...args)).stderr, /draft/);
        assert.deepEqual(questions(), []);
      }
      assert.doesNotMatch((await runIn({ 'known.png': FOUR }, ...PREVIEW)).stderr, /draft/);
    });
  });
});

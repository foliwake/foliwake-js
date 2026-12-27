// The drafts folder that a project names (`draftPicturesDir`): `foliwake asset drafts`, the command it prints and the
// reminders go where the engine says (fixtures/engine-cli.mjs), also outside the folder they run in. `asset add` takes
// a picture from there and nothing else from outside. Without an engine that knows, nobody says "no drafts".
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, symlink } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as answers from './fixtures/cli-answers.js';
import { assetHome, writeFiles } from './helpers/asset-project.js';
import { runCli } from './helpers/cli.js';
import { SITE, sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { png } from './helpers/pictures.js';

const ENGINE_BIN = fileURLToPath(new URL('./fixtures/engine-cli.mjs', import.meta.url));
const DRAFTS = '.foliwake/drafts';
const BESIDE = `../lessons/${DRAFTS}`;
const [ONE, TWO] = [1, 2].map(png);
const NAMING = JSON.stringify({ version: 1, sites: [{ code: { root: '.' }, draftPicturesDir: BESIDE }] });

describe('the drafts folder a project names', { timeout: 300_000 }, () => {
  let api;
  let home;
  let folder;
  let code;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  /** code/, which is linked, and lessons/ beside it with one draft. */
  beforeEach(async () => {
    api.reset();
    folder = await realpath(await mkdtemp(path.join(home.root, 'beside-')));
    code = path.join(folder, 'code');
    const link = JSON.stringify({ server: api.origin, site: SITE, org: 'acme' });
    await writeFiles(folder, {
      'code/.foliwake/connection.json': link,
      'code/foliwake.config.json': NAMING,
      [`lessons/${DRAFTS}/signs/arm.png`]: ONE,
    });
  });

  const stepIn = (cwd, at) => ({ path: at, shown: path.relative(cwd, at) });
  /** What an engine tells a command in `cwd`; null in its place: the engine is older. */
  const told = (cwd) => {
    const named = stepIn(cwd, path.join(folder, 'lessons', DRAFTS));
    const usual = stepIn(cwd, path.join(code, DRAFTS));
    const guarded = [stepIn(cwd, path.join(code, '.foliwake')), usual];
    const former = { ...usual, guarded, isNamed: false };
    return { drafts: { ...named, guarded: [named], isNamed: true }, former, codeRoot: code };
  };
  const run = (args, { cwd = code, drafts = told(cwd), env = {} } = {}) => {
    const engine = drafts === null ? {} : { FAKE_DRAFTS: JSON.stringify(drafts) };
    return runCli(args, { cwd, env: { ...home.env, ...engine, ...env }, bin: ENGINE_BIN });
  };
  const withoutEngine = (args, more = {}) => runCli(args, { cwd: code, env: { ...home.env, ...more } });
  const uploads = () => api.state.requests.filter((request) => /^PUT /.test(request)).length;
  const inCatalog = (name) => api.state.catalog.find(name)?.versions.map(({ sha256 }) => sha256) ?? null;

  /** The printed command of the only draft, as a shell reads it. */
  function wordsOf({ json }) {
    const [{ command }] = json.drafts;
    const words = execFileSync('sh', ['-c', `printf '%s\\0' ${command}`], { encoding: 'utf8' }).split('\0');
    return words.slice(1, -1);
  }

  test('a draft beside the content is listed, and the printed command sends it as it is', async () => {
    const listed = await run(['asset', 'drafts', '--json']);
    assert.deepEqual(
      listed.json.drafts.map(({ file, state }) => [file, state]),
      [[`${BESIDE}/signs/arm.png`, 'new']],
    );
    const words = wordsOf(listed);
    assert.deepEqual(words, `asset add ${BESIDE}/signs/arm.png --as signs/arm --update`.split(' '));
    const sent = await run(words);
    assert.equal(sent.code, 0, sent.stderr);
    assert.deepEqual(inCatalog('signs/arm'), [sha256Of(ONE)]);
    assert.equal((await run(['asset', 'drafts'])).code, 0);
  });

  for (const how of ['--config', 'FOLIWAKE_CONFIG']) {
    test(`from another folder with ${how}: the site is the project's, and the printed command runs there`, async () => {
      const cwd = path.join(folder, 'elsewhere');
      await mkdir(cwd);
      const config = '../code/foliwake.config.json';
      const [flags, env] = how === '--config' ? [['--config', config], {}] : [[], { FOLIWAKE_CONFIG: config }];
      const listed = await run(['asset', 'drafts', '--json', ...flags], { cwd, env });
      assert.equal(listed.json.drafts[0].state, 'new', listed.stderr);
      const words = wordsOf(listed);
      assert.deepEqual(words.slice(-6), ['--site', SITE, '--server', api.origin, '--config', config]);
      const sent = await run(words, { cwd });
      assert.equal(sent.code, 0, sent.stderr);
      assert.match(sent.stderr, /local: projectDrafts \{"config":"\.\.\/code\/foliwake\.config\.json","site":"docs"\}/);
      assert.deepEqual(inCatalog('signs/arm'), [sha256Of(ONE)]);
    });
  }

  test('a list of them is made and checked from another folder, by the command that is printed', async () => {
    const cwd = path.join(folder, 'elsewhere');
    await mkdir(cwd);
    const config = '../code/foliwake.config.json';
    const listed = await run(['asset', 'send', '--save', 'batch.json', '--config', config], { cwd });
    assert.equal(listed.code, 0, listed.stderr);
    const next = listed.stdout.trimEnd().split('\n').at(-1);
    const target = `--site ${SITE} --server ${api.origin} --config ${config}`;
    assert.equal(next, `Then: foliwake asset send --list batch.json ${target}`);
    const checked = await run([...next.split(' ').slice(2), '--dry-run', '--json'], { cwd });
    assert.deepEqual([checked.code, checked.json.items[0].state], [0, 'new'], checked.stderr);
  });

  test('from the folder above, the commands for a batch keep the --config that was given', async () => {
    await writeFiles(folder, { [`lessons/${DRAFTS}/signs/stop.png`]: TWO });
    const given = ['--config', 'code/foliwake.config.json'];
    const target = ['--site', SITE, '--server', api.origin, ...given];
    const listed = await run(['asset', 'drafts', ...given], { cwd: folder });
    const save = listed.stdout.trimEnd().split('\n').at(-1).trim().split(' ');
    assert.deepEqual(save, ['foliwake', 'asset', 'send', '--save', 'batch.json', ...target]);
    const saved = await run(save.slice(1), { cwd: folder });
    assert.equal(saved.code, 0, saved.stderr);
    const next = saved.stdout.trimEnd().split('\n').at(-1).split(' ');
    assert.deepEqual(next, ['Then:', 'foliwake', 'asset', 'send', '--list', 'batch.json', ...target]);
    const checked = await run([...next.slice(2), '--dry-run'], { cwd: folder });
    assert.equal(checked.code, 0, checked.stderr);
    assert.match(checked.stderr, /local: projectDrafts \{"config":"code\/foliwake\.config\.json"/);
  });

  /** Files outside of the folder the command runs in, which it refuses. */
  const OUTSIDE = {
    'a picture beside the drafts folder': '../lessons/other.png',
    'a picture through ".." out of it': `${BESIDE}/../other.png`,
    'a data file in it, which would get a pointer beside it': `${BESIDE}/map.mp3`,
    'a hidden picture in it': `${BESIDE}/.arm.png`,
    'a link in it': `${BESIDE}/linked.png`,
    'a picture through a linked folder in it': `${BESIDE}/away/other.png`,
    'a file that is not there': `${BESIDE}/gone.png`,
  };
  for (const [what, file] of Object.entries(OUTSIDE)) {
    test(`asset add refuses ${what}`, async () => {
      await writeFiles(folder, {
        'lessons/other.png': TWO,
        'lessons/.foliwake/other.png': TWO,
        [`lessons/${DRAFTS}/map.mp3`]: 'x',
        [`lessons/${DRAFTS}/.arm.png`]: TWO,
      });
      await symlink(path.join(folder, 'lessons/other.png'), path.join(folder, 'lessons', DRAFTS, 'linked.png'));
      await symlink(path.join(folder, 'lessons'), path.join(folder, 'lessons', DRAFTS, 'away'));
      const name = file.endsWith('.png') ? ['--as', 'x'] : [];
      const refused = await run(['asset', 'add', file, ...name]);
      assert.equal(refused.code, 2, refused.stderr);
      assert.match(refused.stderr, /outside this folder|does not exist/);
      assert.equal(uploads(), 0);
    });
  }

  test('a drafts folder that is a link opens nothing', async () => {
    await symlink(path.join(folder, 'lessons', DRAFTS), path.join(folder, 'linked'));
    const link = stepIn(code, path.join(folder, 'linked'));
    const drafts = { ...told(code), drafts: { ...link, guarded: [link], isNamed: true } };
    const refused = await run(['asset', 'add', '../linked/signs/arm.png', '--as', 'x'], { drafts });
    assert.equal(refused.code, 2, refused.stderr);
    const listed = await run(['asset', 'drafts', '--json'], { drafts });
    assert.match(listed.json.drafts[0].says, /linked is a link/);
  });

  test('a file in this folder is taken without a word to the engine', async () => {
    await writeFiles(code, { 'arm.png': ONE });
    const sent = await run(['asset', 'add', 'arm.png', '--as', 'signs/arm']);
    assert.equal(sent.code, 0, sent.stderr);
    assert.doesNotMatch(sent.stderr, /projectDrafts/);
  });

  test('pictures left at the usual place are named, not judged, and the command exits 1', async () => {
    await writeFiles(code, { [`${DRAFTS}/signs/leg.png`]: TWO });
    api.state.catalog.put('signs/arm', [{ sha256: sha256Of(ONE), ext: 'png' }]);
    const text = await run(['asset', 'drafts']);
    assert.equal(text.code, 1);
    assert.match(text.stdout, new RegExp(`^Left in ${DRAFTS}, and shown nowhere: .* in ${BESIDE}\\.$`, 'm'));
    assert.match(text.stdout, /^ {2}\.foliwake\/drafts\/signs\/leg\.png$/m);
    const { json } = await run(['asset', 'drafts', '--json']);
    assert.deepEqual(json.left, { folder: DRAFTS, files: [`${DRAFTS}/signs/leg.png`] });
    assert.equal(json.drafts.length, 1);
  });

  test('a folder that is not there yet has no drafts', async () => {
    const gone = stepIn(code, path.join(folder, 'lessons/.foliwake/none'));
    const drafts = { ...told(code), drafts: { ...gone, guarded: [gone], isNamed: true } };
    const listed = await run(['asset', 'drafts'], { drafts });
    assert.deepEqual([listed.code, listed.stdout], [0, 'No draft pictures in ../lessons/.foliwake/none.\n']);
  });

  describe('when no engine can say where the folder is', () => {
    const WAYS = {
      'no engine': [(args) => withoutEngine(args), /needs the Foliwake engine/],
      'an older engine': [(args) => run(args, { drafts: null }), /older than this command/],
      'a project the engine refuses': [
        (args) => run(args, { drafts: { refuses: 'CONFIG_UNTRUSTED' } }),
        /the project was refused/,
      ],
    };
    for (const [what, [call, why]] of Object.entries(WAYS)) {
      test(`${what}: a project that names one is told so, never "no drafts"`, async () => {
        const asked = await call(['asset', 'drafts']);
        assert.deepEqual([asked.code, asked.stdout], [2, '']);
        assert.match(asked.stderr, /"draftPicturesDir"\), which was not looked at/);
        assert.match(asked.stderr, why);
        assert.equal((await call(['asset', 'add', `${BESIDE}/signs/arm.png`, '--as', 'x'])).code, 2);
        assert.equal(uploads(), 0);
      });

      test(`${what}: a project that names none is looked at as before`, async () => {
        await writeFiles(code, { 'foliwake.config.json': '{"version":1,"sites":[{}]}', [`${DRAFTS}/a.png`]: ONE });
        const asked = await call(['asset', 'drafts']);
        assert.match(asked.stdout, /^\.foliwake\/drafts\/a\.png: new$/m, asked.stderr);
      });
    }

    test('--config needs the engine', async () => {
      for (const args of [['drafts'], ['add', 'a.png', '--as', 'a']]) {
        const refused = await withoutEngine(['asset', ...args, '--config', 'foliwake.config.json']);
        assert.deepEqual([refused.code, /--config needs the Foliwake engine/.test(refused.stderr)], [2, true]);
      }
    });

    test('FOLIWAKE_CONFIG names the project that is asked about', async () => {
      const env = { FOLIWAKE_CONFIG: path.join(code, 'foliwake.config.json') };
      const other = await home.folder({ [`${DRAFTS}/a.png`]: ONE });
      const asked = await other.asset(['drafts'], env);
      assert.equal(asked.code, 2);
      assert.match(asked.stderr, /was not looked at/);
    });
  });

  test('the reminder of a preview looks there, and names what is left', async () => {
    const done = { ...answers.operation('sync', { siteRelease: `sr_${'1'.repeat(32)}`, diagnostics: [] }), id: 'x' };
    const CORE = {
      'sources.list': { sources: [{ id: 'content', plugin: 'cli-push', selected: null }] },
      'sources.push': done,
      'sites.list': answers.sitesList,
      'channels.preview': done,
      'channels.changes': { pages: [], onlyLive: [] },
      'operations.wait': done,
    };
    api.state.live = { site_release: 'sr_0', code_release: 'cd_0', generation: 1 };
    api.state.intercept = (request) => {
      const data = CORE[request.split('/').at(-1)];
      return data ? { status: 200, body: { result: { data } } } : undefined;
    };
    await writeFiles(code, {
      'content/a.md': '---\nid: a\n---\n\n# A\n',
      [`${DRAFTS}/b.png`]: TWO,
      'styles.css': 'b{}\n',
    });
    const git = (...args) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: code });
    git('init', '--quiet');
    git('add', 'styles.css');
    git('commit', '--quiet', '-m', 'code');
    const notesOf = ({ stderr }) => stderr.split('\n').filter((line) => line.startsWith('Note: '));
    const previewed = await run(['preview']);
    assert.equal(previewed.code, 0, previewed.stderr);
    assert.deepEqual(notesOf(previewed), [
      'Note: 1 draft picture(s) not in the media catalog as here, or not verified: signs/arm. ' +
        'See `foliwake asset drafts`.',
      `Note: 1 draft picture(s) left in ${DRAFTS}, not looked at: the project uses ${BESIDE} now.`,
    ]);
    const [note, ...others] = notesOf(await withoutEngine(['preview']));
    assert.deepEqual(others, []);
    assert.match(note, /draft pictures were not looked at.*needs the Foliwake engine/);
  });
});

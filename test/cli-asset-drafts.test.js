// `foliwake asset drafts` against a fake server: the state of each picture of `.foliwake/drafts/` beside the catalog,
// the command that sends it, the exit code, and that nothing is sent. Which names and files are drafts at all, and that
// no link is followed. An older server, a lost answer and a folder linked to another site.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { listDrafts } from '../packages/cli/dist/media/draft-files.js';
import { assetHome } from './helpers/asset-project.js';
import { sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const DRAFTS = '.foliwake/drafts';
const png = (seed) => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(500, seed)]);
const jpg = (seed) => Buffer.concat([Buffer.from('\xff\xd8\xff', 'latin1'), Buffer.alloc(500, seed)]);
const fileOf = (bytes, ext = 'png') => ({ sha256: sha256Of(bytes), ext });
const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map(png);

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
  const questions = () => catalog().requests.filter(({ name }) => name === 'media.resolve');
  /** A linked project with these drafts, by their path below the drafts folder. */
  const project = (drafts, options) => {
    const files = Object.entries(drafts).map(([file, bytes]) => [`${DRAFTS}/${file}`, bytes]);
    return home.folder(Object.fromEntries(files), options);
  };
  async function report(folder, args = []) {
    const run = await folder.asset(['drafts', '--json', ...args]);
    assert.ok(run.json, run.stderr);
    return { ...run, drafts: run.json.drafts };
  }
  const statesOf = (drafts) =>
    Object.fromEntries(drafts.map(({ file, state }) => [file.slice(DRAFTS.length + 1), state]));

  const HISTORY = [fileOf(ONE), fileOf(TWO), fileOf(ONE), fileOf(THREE)];
  const UNTOLD = { tellsVersions: false };
  const IN_PART = { historyMax: 2 };
  const LARGE = Buffer.concat([ONE, Buffer.alloc(2000)]);
  // [what, the draft's file and bytes, the versions in the catalog, more of the catalog, the state, version, its text]
  const STATES = [
    ['a name the catalog does not have', 'a.png', ONE, null, {}, 'new', undefined, /no such picture/],
    ['bytes of no version', 'a.png', FOUR, HISTORY, {}, 'different', undefined, /than version 4, which the site shows/],
    ['bytes of the current version', 'a.png', THREE, HISTORY, {}, 'matches', 4, /version 4, the current one/],
    ['bytes of an earlier version', 'a.png', TWO, HISTORY, {}, 'matches', 2, /earlier one; .* restore version 2/],
    ['bytes of two earlier versions', 'a.png', ONE, HISTORY, {}, 'matches', 3, /version 3, an earlier one/],
    ['a version brought back', 'a.png', ONE, HISTORY.slice(0, 3), {}, 'matches', 3, /version 3, the current one/],
    ['.jpeg is .jpg', 'a.jpeg', jpg(1), [fileOf(jpg(1), 'jpg')], {}, 'matches', 1, /the current one/],
    ['.PNG is .png', 'a.PNG', ONE, [fileOf(ONE)], {}, 'matches', 1, /the current one/],
    ['another format', 'a.jpg', jpg(1), [fileOf(jpg(1), 'png')], {}, 'different', undefined, /another picture/],
    ['a history told in part', 'a.png', FOUR, HISTORY, IN_PART, 'not-verified', undefined, /did not tell all/],
    ['found in a history told in part', 'a.png', ONE, HISTORY, IN_PART, 'matches', 3, /version 3/],
    ['no versions told', 'a.png', TWO, HISTORY, UNTOLD, 'not-verified', undefined, /did not tell all/],
    ['no versions, the current one', 'a.png', THREE, HISTORY, UNTOLD, 'matches', 4, /the current one/],
    ['larger than the site takes', 'a.png', LARGE, null, { maxBytes: 1000 }, 'invalid', undefined, /the site takes/],
    ['large and in the catalog', 'a.png', LARGE, [fileOf(LARGE)], { maxBytes: 1000 }, 'matches', 1, /current/],
  ];
  for (const [what, file, bytes, versions, more, state, version, says] of STATES) {
    test(`${what}: ${state}`, async () => {
      if (versions) catalog().put('a', versions);
      Object.assign(catalog(), more);
      const run = await report(await project({ [file]: bytes }));
      const [draft] = run.drafts;
      assert.deepEqual([draft.name, draft.file, draft.state], ['a', `${DRAFTS}/${file}`, state]);
      assert.equal(draft.version, version);
      assert.match(draft.says, says);
      assert.equal(run.code, state === 'matches' ? 0 : 1);
      const isToSend = ['new', 'different', 'not-verified'].includes(state);
      assert.equal(draft.command, isToSend ? `foliwake asset add ${DRAFTS}/${file} --as a --update` : null);
    });
  }

  test('a former name is invalid before any comparison, with the present one', async () => {
    catalog().put('signs/new', [fileOf(ONE)], { aliases: ['signs/old'] });
    const run = await report(await project({ 'signs/old.png': ONE }));
    assert.deepEqual([run.drafts[0].state, run.drafts[0].command, run.code], ['invalid', null, 1]);
    assert.match(run.drafts[0].says, /signs\/old is a former name: the picture is signs\/new now/);
  });

  test('the text, whose command sends the picture; the draft stays and is in the catalog then', async () => {
    const folder = await project({ 'signs/left-arm.png': ONE });
    const run = await folder.asset(['drafts']);
    assert.equal(run.code, 1);
    const command = `foliwake asset add ${DRAFTS}/signs/left-arm.png --as signs/left-arm --update`;
    assert.equal(
      run.stdout,
      `signs/left-arm: new\n  ${DRAFTS}/signs/left-arm.png\n  the media catalog has no such picture.\n  ${command}\n` +
        '1 draft(s): 1 not in the media catalog as here.\n',
    );
    assert.deepEqual(new Set(catalog().requests.map(({ name }) => name)), new Set(['media.resolve']));
    const sent = await folder.asset(command.split(' ').slice(2));
    assert.equal(sent.code, 0, sent.stderr);
    const again = await folder.asset(['drafts']);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /^signs\/left-arm: matches version 1 \(current\)\n/);
    assert.equal(await folder.has(`${DRAFTS}/signs/left-arm.png`), true);
  });

  test('a site and a server named on the command line are named in the command too', async () => {
    const folder = await project({ 'a.png': ONE }, { linked: false });
    const run = await report(folder, ['--site', 'docs', '--server', api.origin]);
    assert.match(run.drafts[0].command, new RegExp(`--as a --update --site docs --server ${api.origin}$`));
  });

  test('no folder, an empty one, one with other files only: said, exit 0, nothing asked, no link needed', async () => {
    const linkless = { linked: false };
    const none = await (await home.folder({ 'a.png': ONE }, linkless)).asset(['drafts']);
    assert.deepEqual([none.code, none.stdout], [0, `No drafts: there is no folder ${DRAFTS}.\n`]);
    const others = await project({ 'notes.txt': 'x', 'a.psd': 'x', '.DS_Store': 'x', '.hidden.png': ONE }, linkless);
    const run = await others.asset(['drafts']);
    assert.deepEqual([run.code, run.stdout], [0, `No drafts in ${DRAFTS}.\n`]);
    assert.deepEqual(api.state.requests, []);
  });

  test('many drafts: at most 200 names and a short address for one request, none asked twice', async () => {
    const long = 'x'.repeat(60);
    const names = Array.from({ length: 230 }, (_, at) => (at < 210 ? `n${at}` : `${long}/${at}`));
    const run = await report(await project(Object.fromEntries(names.map((name) => [`${name}.png`, ONE]))));
    assert.equal(run.drafts.length, 230);
    const asked = questions().map(({ input }) => input.names);
    assert.ok(asked.length > 1 && asked.every((some) => some.length <= 200), `${asked.map((some) => some.length)}`);
    assert.deepEqual(asked.flat().sort(), [...names].sort());
  });

  test('an older server refuses the question about versions: asked again without it, once', async () => {
    catalog().tellsVersions = false;
    const names = Array.from({ length: 210 }, (_, at) => `n${at}`);
    await report(await project(Object.fromEntries(names.map((name) => [`${name}.png`, ONE]))));
    const [first, ...others] = questions().map(({ input }) => input.versions);
    assert.equal(first, true);
    assert.ok(others.length >= 2 && others.every((versions) => versions === undefined), String(others));
  });

  const busy = { code: 'CATALOG_BUSY', category: 'busy', retryable: true, message: 'Not in time.' };
  for (const [what, failure, code] of [
    ['lost', 'lost', 'SERVER_UNREACHABLE'],
    ['a refusal', busy, 'CATALOG_BUSY'],
  ]) {
    test(`no answer (${what}): not verified, with the reason; what needs no answer is told all the same`, async () => {
      catalog().intercept = () => failure;
      const run = await report(await project({ 'a.png': ONE, 'B.png': TWO }));
      assert.equal(run.code, 1);
      assert.deepEqual(statesOf(run.drafts), { 'a.png': 'not-verified', 'B.png': 'invalid' });
      assert.equal(run.json.error.code, code);
      assert.match(run.stderr, new RegExp(`Error: .*${code}`));
    });
  }

  test('a server without a media catalog is named as older', async () => {
    api.state.catalog = null;
    const run = await report(await project({ 'a.png': ONE }));
    assert.deepEqual([run.code, run.drafts[0].state], [1, 'not-verified']);
    assert.match(run.stderr, /its Foliwake engine is older than this command/);
  });

  test('a folder linked to another site: only the answers of that site count', async () => {
    const other = await startFilesApi();
    try {
      catalog().put('a', [fileOf(ONE)]);
      const folder = await project({ 'a.png': ONE });
      assert.equal((await report(folder)).drafts[0].state, 'matches');
      const link = JSON.stringify({ server: other.origin, site: 'docs', org: 'acme' });
      await writeFile(path.join(folder.cwd, '.foliwake/connection.json'), link);
      const run = await folder.asset(['drafts', '--json'], { FOLIWAKE_SERVER: other.origin });
      assert.equal(run.json.drafts[0].state, 'new', run.stderr);
    } finally {
      await other.close();
    }
  });

  // [the file, its bytes, the state, what is said]
  const FILES = [
    ['a--b.png', ONE, 'new', /no such/],
    ['a-/b_.png', ONE, 'new', /no such/],
    ['Signs/Left arm.png', ONE, 'invalid', /Rename it to \.foliwake\/drafts\/signs\/left-arm\.png$/],
    ['v1.2.png', ONE, 'invalid', /Rename it to \.foliwake\/drafts\/v1-2\.png$/],
    ['-a.png', ONE, 'invalid', /Rename it to \.foliwake\/drafts\/a\.png$/],
    ['стоп.png', ONE, 'invalid', /gives no name of the media catalog/],
    [`${'a/'.repeat(10)}b.png`, ONE, 'invalid', /at most 10 parts/],
    ['a.svg', '<svg/>', 'invalid', /a SVG file, which no page shows/],
    ['a.png', '', 'invalid', /is empty/],
    ['a.png', 'text', 'invalid', /does not hold a PNG picture\. Export it again/],
    ['a.png', jpg(1), 'invalid', /not hold a PNG picture but a JPG one\. Give it the extension \.jpg/],
  ];
  for (const [file, bytes, state, says] of FILES) {
    test(`the file ${file} (${bytes.length} bytes): ${state}`, async () => {
      const run = await report(await project({ [file]: bytes }));
      assert.deepEqual(statesOf(run.drafts), { [file]: state });
      assert.match(run.drafts[0].says, says);
    });
  }

  test('two extensions of one name: both invalid, each with both files; the others go on', async () => {
    const run = await report(await project({ 'a.png': ONE, 'a.jpg': jpg(1), 'b.png': TWO }));
    assert.deepEqual(statesOf(run.drafts), { 'a.jpg': 'invalid', 'a.png': 'invalid', 'b.png': 'new' });
    for (const { says } of run.drafts.slice(0, 2)) assert.match(says, /2 files are a draft of a: .*a\.jpg, .*a\.png/);
    assert.deepEqual(questions()[0].input.names, ['b']);
  });

  test('a file larger than any original is refused before it is read', async () => {
    const folder = await project({ 'a.png': ONE });
    await truncate(path.join(folder.cwd, DRAFTS, 'a.png'), 65 * 1024 * 1024);
    const run = await report(folder);
    assert.match(run.drafts[0].says, /is 65\.0 MB; a picture of the catalog is at most 64\.0 MB/);
  });

  describe('no link is followed, only regular files are read', () => {
    const at = (folder, ...below) => path.join(folder.cwd, '.foliwake', ...below);
    // [what, how the folder is changed, the names that a page may give, says]
    const LINKS = [
      ['a file', (folder) => symlink('../../out.png', at(folder, 'drafts/a.png')), 'a', /a\.png is a link/],
      ['a folder', (folder) => symlink('../../out', at(folder, 'drafts/signs')), 'signs', /signs is a link/],
      ['a broken link', (folder) => symlink('gone', at(folder, 'drafts/a.png')), 'a', /a\.png is a link/],
      [
        'the drafts folder',
        async (folder) => {
          await rm(at(folder, 'drafts'), { recursive: true });
          await symlink('../out', at(folder, 'drafts'));
        },
        '',
        /^\.foliwake\/drafts is a link/,
      ],
      [
        'the state folder',
        async (folder) => {
          await rename(at(folder), path.join(folder.cwd, 'state'));
          await symlink('state', at(folder));
        },
        '',
        /^\.foliwake is a link/,
      ],
    ];
    for (const [what, change, name, says] of LINKS) {
      test(what, async () => {
        const folder = await home.folder({ 'out.png': ONE, 'out/b.png': ONE, [`${DRAFTS}/notes.txt`]: 'x' });
        await change(folder);
        const [draft, ...others] = await listDrafts(folder.cwd);
        assert.equal(draft.name, name);
        assert.match(draft.problem, says);
        assert.deepEqual(others, []);
        assert.equal((await report(folder)).code, 1);
        assert.deepEqual(questions(), []);
      });
    }

    test('a state folder behind a link that has no drafts is no concern', async () => {
      const folder = await home.folder({ 'state/connection.json': '{}' }, { linked: false });
      await symlink('state', at(folder));
      assert.equal(await listDrafts(folder.cwd), null);
    });

    test('a pipe under the name of a picture', async () => {
      const folder = await home.folder({});
      await mkdir(at(folder, 'drafts'));
      execFileSync('mkfifo', [at(folder, 'drafts/a.png')]);
      assert.match((await report(folder)).drafts[0].says, /is not a regular file/);
    });

    test('a drafts folder that is a file', async () => {
      const folder = await home.folder({ '.foliwake/drafts': 'x' });
      assert.match((await report(folder)).drafts[0].says, /\.foliwake\/drafts is not a folder/);
    });
  });
});

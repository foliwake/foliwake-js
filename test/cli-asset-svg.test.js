// `foliwake asset` of @foliwake/cli with SVG pictures, against a fake server: a whole folder of them, files that are
// refused here with their lines before a byte is sent, a server that is older than SVG pictures, drafts, and a copy of
// a catalog that has them. The check itself is test/cli-svg-check.test.js.
import assert from 'node:assert/strict';
import { rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { assetHome } from './helpers/asset-project.js';
import { sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { contentOf, listOf, twoSites } from './helpers/media-copy.js';
import { png } from './helpers/pictures.js';
import { HARMFUL, drawn } from './helpers/svg.js';
import { cutVideo } from './helpers/video.js';

const [ONE, TWO] = [1, 2].map(drawn);
const SCRIPT = HARMFUL['a script'][0];
const LINK = HARMFUL['a link to another site'][0];
const AS_FILE = 'To keep the file as it is, unchecked and only to be downloaded, add it with';
const DRAFTS = '.foliwake/drafts';
const olderAt = (origin) =>
  `${origin} does not know SVG pictures: its Foliwake engine is older than this command. Update the server.`;

describe('foliwake asset, SVG pictures', { timeout: 300_000 }, () => {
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
  const sent = () => api.state.requests.filter((request) => request.startsWith('PUT'));
  const pathsNow = () => catalog().items.map((item) => item.path);
  /** Nothing of the command reached the server but questions. */
  const nothingSent = () => assert.deepEqual([sent(), api.state.stored.size, pathsNow()], [[], 0, []]);
  async function ran(project, args, code = 0) {
    const run = await project.asset(args);
    assert.equal(run.code, code, run.stderr);
    return run;
  }

  describe('one file', () => {
    test('is a picture, shown by its reference, and may be a version of one of pixels', async () => {
      const project = await home.folder({ 'content/stop.svg': ONE, 'stop.png': png(1) });
      const run = await ran(project, ['add', 'content/stop.svg', '--alt', 'A stop sign']);
      assert.equal(
        run.stdout,
        `content/stop.svg: added as stop (${ONE.length} B sent)\n  ![A stop sign](asset:stop)\n`,
      );
      assert.deepEqual([...api.state.stored.keys()], [`${sha256Of(ONE)}.svg`]);
      await ran(project, ['add', 'stop.png', '--as', 'stop', '--update']);
      const [{ kind, versions }] = catalog().items;
      assert.deepEqual([kind, versions.map(({ ext }) => ext)], ['image', ['svg', 'png']]);
    });

    test('that is refused is named with its line and the way to keep it, and nothing is sent', async () => {
      const project = await home.folder({ 'stop.svg': SCRIPT });
      const add = ['add', 'stop.svg', '--as', 'stop'];
      const run = await ran(project, [...add, '--json'], 1);
      assert.match(run.stderr, /^Error: stop\.svg: CONTENT_DATA_INVALID: .* it has a script \(line 3\)\. Export/m);
      assert.ok(run.stderr.includes(`${AS_FILE} --as stop --as-file.`), run.stderr);
      assert.equal(run.json.failed[0].code, 'CONTENT_DATA_INVALID');
      nothingSent();
      await ran(project, [...add, '--as-file']);
      assert.equal(catalog().find('stop').kind, 'file');
    });

    test('a name that is a download from before stays one', async () => {
      const project = await home.folder({ 'stop.svg': ONE });
      await ran(project, ['add', 'stop.svg', '--as', 'stop', '--as-file']);
      const run = await ran(project, ['add', 'stop.svg', '--as', 'stop'], 1);
      assert.match(run.stderr, /"stop" is a download, and a picture cannot be a version of it\. Add --as-file/);
    });
  });

  describe('a folder', () => {
    const FILES = { 'drawings/Stop (1).svg': ONE, 'drawings/old/arm.svg': TWO, 'drawings/old/arm-2.png': png(1) };
    const NAMES = ['signs/old/arm', 'signs/old/arm-2', 'signs/stop-1'];

    test('--as is where its names begin; again it changes nothing', async () => {
      const project = await home.folder({ ...FILES, 'drawings/notes.txt': 'x', 'drawings/.hidden.svg': SCRIPT });
      const run = await ran(project, ['add', 'drawings', '--as', 'signs', '--tag', 'road']);
      assert.deepEqual(pathsNow().sort(), NAMES);
      assert.ok(catalog().items.every(({ kind, tags }) => kind === 'image' && tags[0] === 'road'));
      assert.match(run.stderr, /drawings: 1 file\(s\) that are no pictures are left alone\./);
      assert.match(run.stdout, /^drawings\/old\/arm\.svg: added as signs\/old\/arm /m);
      assert.match(run.stdout, /^3 of 3 file\(s\) in the media catalog\.\n$/m);
      const before = sent().length;
      const again = await ran(project, ['add', 'drawings', '--as', 'signs']);
      assert.equal(again.stdout, '3 of 3 file(s) in the media catalog.\n');
      assert.equal(sent().length, before);
    });

    test('below content/ it needs no --as, and can stand beside single files', async () => {
      const project = await home.folder({
        'content/signs/stop.svg': ONE,
        'content/a.svg': TWO,
        'content/b.svg': SCRIPT,
      });
      await ran(project, ['add', 'content/signs', 'content/a.svg']);
      assert.deepEqual(pathsNow().sort(), ['a', 'signs/stop']);
    });

    test('with files that are refused: each with its line, all at once, and nothing is sent', async () => {
      const broken = Object.entries(HARMFUL).map(([what, [text]]) => [`drawings/${what}.svg`, text]);
      const project = await home.folder({ ...FILES, ...Object.fromEntries(broken) });
      const run = await ran(project, ['add', 'drawings', '--as', 'signs', '--json'], 1);
      for (const [what, [, why, line]] of Object.entries(HARMFUL)) {
        const told = run.stderr.split('\n').find((each) => each.startsWith(`Error: drawings/${what}.svg: `));
        assert.match(told ?? '', why, what);
        if (line !== null) assert.ok(told.includes(`(line ${line})`), told);
      }
      const all = broken.length + 3;
      assert.ok(run.stderr.includes(`Nothing was sent: ${broken.length} of ${all} files are refused.`), run.stderr);
      assert.equal(run.stderr.split('--as-file').length, 2, 'the way to keep one is told once');
      assert.deepEqual([run.json.added, run.json.failed.length, run.json.notTried.length], [[], broken.length, 3]);
      assert.deepEqual(api.state.requests, [], 'the server is not even asked');
    });

    test('the same rule for every format that is checked here: a broken video stops the drawings too', async () => {
      const project = await home.folder({ 'content/a.svg': ONE, 'content/turn.mp4': cutVideo() });
      const run = await ran(project, ['add', 'content/a.svg', 'content/turn.mp4'], 1);
      assert.match(run.stderr, /turn\.mp4: CONTENT_DATA_INVALID: The file is cut off/);
      assert.match(run.stderr, /Nothing was sent: 1 of 2 files are refused\./);
      nothingSent();
      assert.equal(await project.has('content/turn.mp4.ptr'), false);
    });

    const WRONG = {
      'outside content/ without a name': [['drawings'], /drawings is not below content\/; say where .* --as <name>/],
      'a name the catalog does not have': [['drawings', '--as', 'Signs/'], /--as Signs\/: a name in the catalog has/],
      'an alt text for all': [
        ['drawings', '--as', 'a', '--alt', 'x'],
        /--alt is for one file, and drawings is a folder/,
      ],
      'all as downloads': [['drawings', '--as', 'a', '--as-file'], /--as-file is for one file/],
      'no picture in it': [['texts', '--as', 'a'], /texts has no picture/],
      'two files of one name': [['twins', '--as', 'a'], /twins\/a\.png, twins\/a\.svg: all would be "a\/a"/],
      'outside the project': [['..', '--as', 'a'], /is outside this folder/],
    };
    for (const [what, [args, message]] of Object.entries(WRONG)) {
      test(`refused: ${what}`, async () => {
        const twins = { 'twins/a.svg': ONE, 'twins/a.png': png(1) };
        const project = await home.folder({ ...FILES, ...twins, 'texts/a.txt': 'x' });
        assert.match((await ran(project, ['add', ...args], 2)).stderr, message);
        assert.deepEqual(api.state.requests, []);
      });
    }

    test('that is a link is refused', { skip: process.platform === 'win32' }, async () => {
      const project = await home.folder(FILES);
      await symlink('drawings', path.join(project.cwd, 'link'));
      assert.match((await ran(project, ['add', 'link', '--as', 'a'], 1)).stderr, /link is a symbolic link/);
      nothingSent();
    });

    test('of 300 drawings: some seconds, and five requests for each', async (context) => {
      const files = Array.from({ length: 300 }, (_, at) => [`drawings/set-${at % 7}/d${at}.svg`, drawn(at)]);
      const project = await home.folder(Object.fromEntries(files));
      const began = performance.now();
      const run = await ran(project, ['add', 'drawings', '--as', 'signs', '--json']);
      const first = { ms: Math.round(performance.now() - began), requests: api.state.requests.length };
      assert.equal(run.json.added.length, 300);
      assert.equal(new Set(pathsNow()).size, 300);
      assert.equal(sent().length, 300);
      api.state.requests.length = 0;
      const beganAgain = performance.now();
      await ran(project, ['add', 'drawings', '--as', 'signs']);
      const again = { ms: Math.round(performance.now() - beganAgain), requests: api.state.requests.length };
      context.diagnostic(`300 drawings: ${JSON.stringify({ first, again })}`);
      assert.ok(first.requests <= 5 * 300 + 2, `${first.requests} requests`);
      assert.ok(again.requests <= 2 * 300 + 2, `${again.requests} requests`);
      assert.ok(first.ms < 60_000, `${first.ms} ms`);
    });
  });

  describe('push --images', () => {
    test('names every refused one, and sends the others', async () => {
      const files = { 'content/a.svg': ONE, 'content/b.svg': SCRIPT, 'content/c.svg': LINK, 'content/d.png': png(1) };
      const project = await home.folder(files);
      const run = await ran(project, ['push', '--images', '--json'], 1);
      assert.deepEqual(pathsNow(), ['a', 'd']);
      const [b, c] = run.json.pictures.problems;
      assert.match(b, /^b\.svg: CONTENT_DATA_INVALID: .*\(line 3\)/);
      assert.match(c, /^c\.svg: CONTENT_DATA_INVALID: .*\(line 2\)/);
      assert.match(run.stderr, /^b\.svg: /m);
    });
  });

  describe('a server older than SVG pictures', () => {
    beforeEach(() => (catalog().svg = 'unknown'));

    test('one file: update the server; it becomes a download only when that is asked for', async () => {
      const project = await home.folder({ 'stop.svg': ONE });
      const run = await ran(project, ['add', 'stop.svg', '--as', 'stop', '--json'], 1);
      assert.ok(run.stderr.includes(`Error: stop.svg: ${olderAt(api.origin)}\n`), run.stderr);
      assert.ok(run.stderr.includes(`${AS_FILE} --as stop --as-file.`), run.stderr);
      assert.equal(run.json.failed[0].code, 'MEDIA_KIND_UNSUPPORTED');
      nothingSent();
    });

    test('a folder: told once, and nothing is sent, pictures of pixels neither', async () => {
      const files = Array.from({ length: 30 }, (_, at) => [`drawings/d${at}.svg`, drawn(at)]);
      const project = await home.folder({ ...Object.fromEntries(files), 'drawings/a.png': png(1) });
      const run = await ran(project, ['add', 'drawings', '--as', 'signs', '--json'], 1);
      assert.equal(run.stderr.split(olderAt(api.origin)).length, 2, run.stderr);
      assert.match(run.json.error.problem, /Update the server\. Nothing was sent\.$/);
      assert.equal(run.json.notTried.length, 31);
      assert.doesNotMatch(run.stderr, /fwdl|as-file/);
      assert.equal(api.state.requests.length, 1);
      nothingSent();
    });

    test('push --images: told once, and the others go on', async () => {
      const project = await home.folder({ 'content/a.svg': ONE, 'content/b.svg': TWO, 'content/c.png': png(1) });
      const run = await ran(project, ['push', '--images', '--json'], 1);
      assert.deepEqual(run.json.pictures.problems, [`2 .svg file(s) not sent: ${olderAt(api.origin)}`]);
      assert.deepEqual(pathsNow(), ['c']);
    });

    test('send: a new one and a version are refused before anything is sent', async () => {
      catalog().put('b', [{ sha256: sha256Of(png(1)), ext: 'png' }]);
      const project = await home.folder({ [`${DRAFTS}/a.svg`]: ONE, [`${DRAFTS}/b.svg`]: TWO });
      const run = await ran(project, ['send', '--save', 'batch.json', '--json'], 1);
      assert.deepEqual(
        run.json.items.map(({ name, state, why }) => [name, state, why.split(';')[0]]),
        ['a', 'b'].map((name) => [name, 'refused', `MEDIA_KIND_UNSUPPORTED: ${olderAt(api.origin)}`]),
      );
      assert.deepEqual(sent(), []);
    });
  });

  describe('drafts', () => {
    test('an SVG is a draft as any picture, one that is refused is invalid with its line, .svgz is none', async () => {
      const files = { 'a.svg': ONE, 'b.svg': SCRIPT, 'c.svgz': HARMFUL['a compressed one'][0] };
      const drafts = Object.entries(files).map(([file, bytes]) => [`${DRAFTS}/${file}`, bytes]);
      const project = await home.folder(Object.fromEntries(drafts));
      const { json } = await ran(project, ['drafts', '--json'], 1);
      const [a, b, c] = json.drafts;
      assert.deepEqual([a.name, a.state, b.state, c.state], ['a', 'new', 'invalid', 'invalid']);
      assert.match(a.command, /asset add \.foliwake\/drafts\/a\.svg --as a --update/);
      assert.match(b.says, /^The file cannot be a picture: it has a script \(line 3\)\. Export/);
      assert.match(c.says, /no page shows a picture of the format \.svgz/);
    });

    test('a list of them is sent', async () => {
      const project = await home.folder({ [`${DRAFTS}/signs/a.svg`]: ONE, [`${DRAFTS}/signs/b.svg`]: TWO });
      const saved = await ran(project, ['send', '--save', 'batch.json', '--json']);
      assert.deepEqual(
        saved.json.items.map(({ state }) => state),
        ['new', 'new'],
      );
      const { json } = await ran(project, ['send', '--list', 'batch.json', '--dry-run', '--json']);
      await ran(project, ['send', '--list', 'batch.json', '--approved', json.digest]);
      assert.deepEqual(pathsNow().sort(), ['signs/a', 'signs/b']);
      assert.ok(catalog().items.every(({ kind }) => kind === 'image'));
    });
  });
});

describe('export and import of SVG pictures', { timeout: 200_000 }, () => {
  let sites;
  let folder;
  before(async () => {
    sites = await twoSites();
  });
  after(() => sites?.close());
  beforeEach(async () => {
    sites.reset();
    folder = await sites.newFolder();
    sites.from.put('signs/stop', [png(1), ONE], { format: { ext: 'svg' }, alt: 'A stop sign' });
    sites.from.put('signs/stop-file', [ONE], { format: { ext: 'fwdl', original: 'svg' } });
    sites.from.put('signs/arm', [png(2)]);
    const run = await sites.from.run(['export', folder]);
    assert.equal(run.code, 0, run.stderr);
  });
  const imported = () => sites.to.run(['import', folder, '--yes', '--json']);

  test('a picture and a download of the same bytes, each as it was', async () => {
    const { items } = await listOf(folder);
    assert.deepEqual(
      items.map(({ name, kind, ext, original, file }) => [name, kind, ext, original, file]),
      [
        ['signs/arm', 'image', 'png', null, 'signs/arm.png'],
        ['signs/stop', 'image', 'svg', null, 'signs/stop.svg'],
        ['signs/stop-file', 'file', 'fwdl', 'svg', 'signs/stop-file.svg'],
      ],
    );
    const run = await imported();
    assert.equal(run.code, 0, run.stderr);
    const kinds = Object.entries(contentOf(sites.to)).map(([name, { kind, shows }]) => [name, kind, shows]);
    assert.deepEqual(kinds.sort(), [
      ['signs/arm', 'image', sha256Of(png(2))],
      ['signs/stop', 'image', sha256Of(ONE)],
      ['signs/stop-file', 'file', sha256Of(ONE)],
    ]);
  });

  test('a server older than SVG pictures: the plan says to update it, and the others are imported', async () => {
    sites.to.catalog.svg = 'unknown';
    const run = await imported();
    assert.equal(run.code, 1);
    const [arm, stop, download] = run.json.items;
    assert.deepEqual([arm.outcome, stop.state, stop.code], ['done', 'refused', 'MEDIA_KIND_UNSUPPORTED']);
    assert.ok(stop.why.includes(olderAt(sites.to.api.origin)), stop.why);
    assert.equal(download.outcome, 'done');
  });

  test('a file that the check refuses is refused in the plan, with its line', async () => {
    const list = await listOf(folder);
    const item = list.items.find(({ name }) => name === 'signs/stop');
    Object.assign(item, { sha256: sha256Of(SCRIPT), bytes: SCRIPT.length });
    await writeFile(path.join(folder, 'signs/stop.svg'), SCRIPT);
    await rm(path.join(folder, '_media.json'));
    await writeFile(path.join(folder, '_media.json'), JSON.stringify(list));
    const run = await sites.to.run(['import', folder, '--dry-run', '--json']);
    assert.equal(run.code, 1);
    assert.match(run.json.items[1].why, /^signs\/stop\.svg: CONTENT_DATA_INVALID: .* it has a script \(line 3\)/);
    assert.equal(sites.to.asked('PUT'), 0);
  });
});

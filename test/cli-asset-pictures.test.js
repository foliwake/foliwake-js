// The `foliwake asset` commands for pictures of @foliwake/cli against a fake server: add, ls, show, mv, tag and
// push --images. What a name comes from, when bytes are sent, what is refused with which next step, and that a change
// whose answer was lost is sent again with the same request id. Nothing is written in the project.
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { after, before, beforeEach, describe, test } from 'node:test';

import { itemPathOf } from '../packages/cli/dist/media/names.js';
import { assetHome } from './helpers/asset-project.js';
import { sha256Of, startFilesApi } from './helpers/fake-files-api.js';

/** Bytes of a picture, as far as this client looks at them. */
const picture = (seed) => Buffer.concat([Buffer.from('\x89PNG', 'latin1'), Buffer.alloc(500, seed)]);
const ONE = picture(1);
const TWO = picture(2);

describe('the name of a picture', () => {
  const NAMES = [
    ['Signs/Left arm (final).png', 'signs/left-arm-final'],
    ['a__b/C.D.jpeg', 'a__b/c-d'],
    ['École/Été.webp', 'ecole/ete'],
    ['-x-.gif', 'x'],
    ['картинки/стоп.png', null],
    ['signs/!!!.png', null],
  ];
  for (const [file, name] of NAMES) test(`${file} → ${name}`, () => assert.equal(itemPathOf(file), name));
});

describe('foliwake asset, pictures', { timeout: 300_000 }, () => {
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
  const sent = () => api.state.requests.filter((request) => /^PUT /.test(request)).length;
  const folder = (files) => home.folder(files);
  async function done(project, args) {
    const run = await project.asset(args);
    assert.equal(run.code, 0, run.stderr);
    return run;
  }

  test('add: an item named by its path below content/, with its reference; the project is left as it was', async () => {
    const project = await folder({ 'content/Signs/Left arm.png': ONE });
    const args = ['add', 'content/Signs/Left arm.png', '--alt', 'An [arm]', '--tag', 'b', '--tag', 'a'];
    const run = await done(project, [...args, '--json']);
    const [added] = run.json.added;
    assert.deepEqual(
      [added.path, added.version, added.created, added.outcome, added.sha256, added.sent],
      ['signs/left-arm', 1, true, 'created', sha256Of(ONE), ONE.length],
    );
    assert.equal(added.reference, '![An \\[arm\\]](asset:signs/left-arm)');
    const [item] = catalog().items;
    assert.deepEqual([item.alt, item.tags, item.title], ['An [arm]', ['a', 'b'], 'left-arm']);
    assert.deepEqual(await readdir(`${project.cwd}/content/Signs`), ['Left arm.png'], 'no pointer');
    assert.equal(await project.has('content/.gitignore'), false);
  });

  test('add: the same picture again changes nothing and sends nothing', async () => {
    const project = await folder({ 'content/a.png': ONE });
    await done(project, ['add', 'content/a.png']);
    const again = await done(project, ['add', 'content/a.png', '--json']);
    assert.deepEqual([again.json.added[0].outcome, again.json.added[0].created], ['unchanged', false]);
    assert.deepEqual([sent(), catalog().items.length], [1, 1]);
  });

  test('add: words for a picture that is there already are not set, and that is said with the command', async () => {
    const project = await folder({ 'content/a.png': ONE });
    await done(project, ['add', 'content/a.png', '--alt', 'Old', '--tag', 'x']);
    const words = ['--alt', "The driver's arm", '--title', 'a', '--tag', 'x', '--tag', 'y'];
    const run = await done(project, ['add', 'content/a.png', ...words]);
    const command = `foliwake asset add content/a.png --as a --update --alt 'The driver'\\''s arm' --tag x --tag y`;
    assert.match(run.stderr, /content\/a\.png: not changed: alt text, tags\. .* only with --update:/);
    assert.ok(run.stderr.includes(`\n  ${command}\n`), run.stderr);
    assert.deepEqual([catalog().items[0].alt, catalog().items[0].tags], ['Old', ['x']]);
    const told = await done(project, ['add', 'content/a.png', ...words, '--json']);
    assert.deepEqual([told.json.added[0].outcome, told.json.added[0].notSet], ['unchanged', ['alt', 'tags']]);

    const turned = await done(project, ['add', 'content/a.png', '--alt', 'Left \u202egnis\u202c \u05e9\u05dc\u05d8']);
    assert.match(turned.stderr, /only with --update\. Run the same command again with it\.\n/);
    assert.doesNotMatch(turned.stderr, /foliwake asset add|\ufffd/);

    await done(project, ['add', 'content/a.png', '--update', ...words]);
    assert.deepEqual([catalog().items[0].alt, catalog().items[0].tags], ["The driver's arm", ['x', 'y']]);
    const same = await done(project, ['add', 'content/a.png', ...words, '--json']);
    assert.equal(same.json.added[0].notSet, undefined);
    assert.doesNotMatch(same.stderr, /not changed/);
  });

  test('add: another picture under the name is refused; --update makes it the new version', async () => {
    const project = await folder({ 'content/a.png': ONE, 'new.png': TWO });
    await done(project, ['add', 'content/a.png']);
    const refused = await project.asset(['add', 'new.png', '--as', 'a']);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /"a" shows another picture\. Add --update .* or name it --as <name>/);
    assert.equal(sent(), 1, 'refused before a byte is sent');
    const updated = await done(project, ['add', 'new.png', '--as', 'a', '--update', '--alt', 'New', '--json']);
    assert.deepEqual([updated.json.added[0].version, updated.json.added[0].created], [2, false]);
    assert.deepEqual([catalog().items[0].alt, catalog().items[0].versions.length], ['New', 2]);
  });

  test('add: a picture another item shows is refused with its name, unless asked for', async () => {
    const project = await folder({ 'content/a.png': ONE });
    await done(project, ['add', 'content/a.png']);
    const refused = await project.asset(['add', 'content/a.png', '--as', 'b']);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /MEDIA_DUPLICATE: .*"a"[\s\S]*--allow-duplicate/);
    await done(project, ['add', 'content/a.png', '--as', 'b', '--allow-duplicate']);
    assert.deepEqual(
      catalog().items.map(({ path }) => path),
      ['a', 'b'],
    );
  });

  const USAGE = [
    [
      'a picture outside content/ without a name',
      ['add', 'out.png'],
      1,
      /not below content\/; name the picture with --as/,
    ],
    ['--as for several files', ['add', 'out.png', 'content/a.png', '--as', 'x'], 2, /--as names one file/],
    [
      '--update for a pointer',
      ['add', 'content/a.mp3', '--update'],
      2,
      /--update is for items .* name content\/a\.mp3/,
    ],
    ['tag without tags', ['tag', 'a'], 2, /Name the tags/],
  ];
  for (const [name, args, code, message] of USAGE) {
    test(`refused: ${name}`, async () => {
      const project = await folder({ 'out.png': ONE, 'content/a.png': TWO, 'content/a.mp3': ONE });
      const run = await project.asset(args);
      assert.equal(run.code, code, run.stderr);
      assert.match(run.stderr, message);
      assert.deepEqual([catalog().items.length, sent()], [0, 0]);
    });
  }

  test('a change whose answer was lost, or that the server could not finish, is sent again with its id', async () => {
    const project = await folder({ 'content/a.png': ONE });
    const busy = { code: 'CATALOG_BUSY', category: 'busy', retryable: true, message: 'Not in time.' };
    const planned = [undefined, 'lost', busy, undefined];
    catalog().intercept = (name) => (name === 'media.create' ? planned.shift() : undefined);
    const run = await done(project, ['add', 'content/a.png', '--json']);
    assert.equal(run.json.added[0].outcome, 'created');
    const creates = catalog().requests.filter(({ name }) => name === 'media.create');
    assert.equal(creates.length, 4, 'not stored, lost, busy, answered');
    assert.equal(new Set(creates.map(({ input }) => input.request)).size, 1);
    assert.match(creates[0].input.request, /^rq_\d{8}T\d{6}Z_[0-9a-hjkmnp-tv-z]{12}$/);
    assert.equal(catalog().items.length, 1);
  });

  test('ls gives every page of the list; show, mv and tag work by the old name too', async () => {
    const project = await folder({ 'content/s/a.png': ONE, 'content/s/b.png': TWO });
    await done(project, ['add', 'content/s/a.png', 'content/s/b.png']);
    await done(project, ['mv', 's/a', 'moved/a']);
    const listed = await done(project, ['ls', '--json']);
    assert.deepEqual(
      listed.json.items.map(({ path }) => path),
      ['moved/a', 's/b'],
    );
    assert.match((await done(project, ['ls', '--folder', 's'])).stdout, /^s\/b +image +png 504 B +v1 +\(none\)\n$/);
    const shown = await done(project, ['show', 's/a', '--json']);
    assert.deepEqual([shown.json.path, shown.json.aliases], ['moved/a', ['s/a']]);
    assert.equal(shown.json.reference, '![](asset:moved/a)');
    await done(project, ['tag', 's/a', 'x', 'y']);
    assert.match((await done(project, ['tag', 's/a', 'z', '--remove', 'x'])).stdout, /^moved\/a: y, z\n$/);
    assert.match(
      (await done(project, ['show', 'moved/a'])).stdout,
      /Former names: s\/a[\s\S]*v1 \(current\): png, 504 B, 4×3/,
    );
  });

  test('tag works the tags out again when somebody else changed the item meanwhile', async () => {
    const project = await folder({ 'content/a.png': ONE });
    await done(project, ['add', 'content/a.png']);
    let others = 2;
    catalog().intercept = (name) => {
      if (name !== 'media.edit' || others === 0) return undefined;
      const item = catalog().find('a');
      Object.assign(item, { rev: item.rev + 1, tags: [...item.tags, `other-${others}`] });
      others -= 1;
      return undefined;
    };
    await done(project, ['tag', 'a', 'mine']);
    assert.deepEqual([...catalog().items[0].tags].sort(), ['mine', 'other-1', 'other-2']);
  });

  test('push --images: every picture by its path; two files of one name are refused, the others go on', async () => {
    const files = {
      'content/a.png': ONE,
      'content/s/B c.png': TWO,
      'content/x.png': picture(3),
      'content/X!.jpg': picture(4),
    };
    const project = await folder(files);
    const run = await project.asset(['push', '--images', '--json']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /X!\.jpg, x\.png: all would be "x"; name them with --as/);
    assert.deepEqual(
      run.json.pictures.added.map(({ path }) => path),
      ['a', 's/b-c'],
    );
    assert.deepEqual(
      catalog().items.map(({ path }) => path),
      ['a', 's/b-c'],
    );
  });

  test('push without --images leaves the pictures alone', async () => {
    const project = await folder({ 'content/a.png': ONE });
    await done(project, ['push']);
    assert.deepEqual(catalog().requests, []);
  });

  test('a server without a media catalog is named as older', async () => {
    api.state.catalog = null;
    const project = await folder({ 'content/a.png': ONE });
    const run = await project.asset(['add', 'content/a.png']);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /has no media catalog: its Foliwake engine is older than this command/);
  });
});

// The trash of the media catalog through `foliwake asset`: trash, restore and ls --trash, and what every other command
// says of a picture that is there. The fake server holds the state; the rules are the engine's.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assetHome } from './helpers/asset-project.js';
import { runCli } from './helpers/cli.js';
import { sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { png } from './helpers/pictures.js';

const ENGINE_BIN = fileURLToPath(new URL('./fixtures/engine-cli.mjs', import.meta.url));
const [ONE, TWO] = [1, 2].map(png);
const fileOf = (bytes) => ({ sha256: sha256Of(bytes), ext: 'png' });

describe('foliwake asset, the trash', { timeout: 300_000 }, () => {
  let api;
  let home;
  let project;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
    project = await home.folder({ 'one.png': ONE, 'two.png': TWO });
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(() => {
    api.reset();
    catalog().put('signs/arm', [fileOf(ONE)], { aliases: ['signs/old'] });
    catalog().put('signs/leg', [fileOf(TWO)]);
  });

  const catalog = () => api.state.catalog;
  const item = () => catalog().find('signs/arm');
  const changes = () => catalog().requests.filter(({ name }) => /trash|restore/.test(name));
  const uploads = () => api.state.requests.filter((request) => /^PUT /.test(request)).length;
  const asset = (...args) => project.asset(args);
  async function done(...args) {
    const run = await asset(...args);
    assert.equal(run.code, 0, run.stderr);
    return run;
  }
  async function refused(...args) {
    const run = await asset(...args);
    assert.equal(run.code, 1, run.stdout);
    return run;
  }

  test('there and back, by any name; a second run is no error and sends nothing', async () => {
    const run = await done('trash', 'signs/old');
    assert.equal(run.stdout, 'signs/arm is in the trash. To take it out: foliwake asset restore signs/arm\n');
    assert.equal(item().state, 'trashed');
    assert.equal((await done('trash', 'signs/arm')).stdout, 'signs/arm is in the trash already.\n');
    const back = await done('restore', `~${item().id}`);
    assert.equal(back.stdout, 'signs/arm is back, at version 1.\n  ![](asset:signs/arm)\n');
    assert.equal((await done('restore', 'signs/arm')).stdout, 'signs/arm is not in the trash.\n');
    assert.deepEqual([item().state, item().trashed, changes().length], ['active', null, 2]);
    assert.ok(changes().every(({ input }) => input.item === `~${item().id}` && Number.isInteger(input.rev)));
  });

  test('--json answers the item with its state', async () => {
    const { json } = await done('trash', 'signs/arm', '--json');
    assert.deepEqual([json.path, json.state, json.trashed.by], ['signs/arm', 'trashed', 'acct_1']);
    assert.deepEqual((await done('restore', 'signs/arm', '--json')).json.state, 'active');
  });

  test('a picture that a page shows stays; the pages are named, with the way to all of them', async () => {
    catalog().shown['signs/arm'] = [{ id: 'one', live: true }];
    const run = await refused('trash', 'signs/arm');
    assert.match(run.stderr, /MEDIA_ITEM_IN_USE: A page shows it: \/one\./);
    assert.match(run.stderr, /`foliwake asset usage <name>` lists all pages/);
    assert.equal(item().state, 'active');
  });

  test('an answer that was lost: the same request again, once', async () => {
    let isFirst = true;
    catalog().intercept = (name) => {
      if (name !== 'media.trash' || !isFirst) return undefined;
      isFirst = false;
      return 'lost';
    };
    await done('trash', 'signs/arm');
    assert.equal(new Set(changes().map(({ input }) => input.request)).size, 1);
    assert.deepEqual([changes().length, item().rev], [2, 2]);
  });

  test('ls lists it only with --trash, show and usage say where it is', async () => {
    await done('trash', 'signs/arm');
    assert.deepEqual(
      (await done('ls', '--json')).json.items.map(({ path }) => path),
      ['signs/leg'],
    );
    assert.match(
      (await done('ls', '--trash')).stdout,
      /^signs\/arm +image +png 1 B +v1 +in the trash since 2026-01-06/,
    );
    assert.deepEqual((await done('ls', '--trash', '--folder', 'other')).stdout, 'The trash is empty.\n');
    const list = catalog().requests.find(({ input }) => input.trashed);
    assert.equal(list.input.order, 'newest');
    assert.match(
      (await done('show', 'signs/arm')).stdout,
      /\nIn the trash since 2026-01-06T09:00:00Z, put there by acct_1\n/,
    );
    const usage = await asset('usage', 'signs/arm');
    assert.match(usage.stdout, /It is in the trash: no page can newly show it\./);
  });

  test('add never puts a file under its name, also with --update and with the same picture', async () => {
    await done('trash', 'signs/arm');
    for (const [name, file] of Object.entries({ 'signs/arm': 'one.png', 'signs/old': 'two.png' })) {
      const run = await refused('add', file, '--as', name, '--update', '--all-pages');
      assert.match(run.stderr, new RegExp(`"${name}" is the name of a picture in the trash`));
      assert.match(run.stderr, /`foliwake asset restore signs\/arm`, or name this one --as <name>/);
    }
    assert.equal(uploads(), 0);
    assert.equal((await done('add', 'one.png', '--as', 'signs/new', '--json')).json.added[0].outcome, 'created');
  });

  test('mv and tag are refused with the way back', async () => {
    await done('trash', 'signs/arm');
    for (const args of [
      ['mv', 'signs/arm', 'signs/new'],
      ['tag', 'signs/arm', 'x'],
    ]) {
      const run = await refused(...args);
      assert.match(run.stderr, /CATALOG_ITEM_TRASHED.*\n.*`foliwake asset restore <name>` takes it out/);
    }
  });

  test('the working files here that still name it are listed after the change', async () => {
    const at = (name, line) => ({ name, file: 'content/a.md', line, page: { id: 'a', path: '/a' } });
    const named = { named: [at('signs/old', 4), at('signs/leg', 5)] };
    const env = { ...home.env, FAKE_NAMED: JSON.stringify(named) };
    const run = await runCli(['asset', 'trash', 'signs/arm'], { cwd: project.cwd, env, bin: ENGINE_BIN });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /Working files here still name it, and cannot be previewed until it is restored:/);
    assert.match(run.stderr, /content\/a\.md:4 {2}\/a, as asset:signs\/old/);
    assert.doesNotMatch(run.stderr, /a\.md:5/);
    const alone = await asset('trash', 'signs/leg');
    assert.match(alone.stderr, /Working files were not looked at/);
  });

  test('a server older than the trash is named as one, and nothing is sent', async () => {
    catalog().hasTrash = false;
    for (const args of [
      ['trash', 'signs/arm'],
      ['restore', 'signs/arm'],
      ['ls', '--trash'],
    ]) {
      assert.match((await refused(...args)).stderr, /has no trash: its Foliwake engine is older than this command/);
    }
    assert.equal(changes().length, 0);
    await done('ls');
  });
});

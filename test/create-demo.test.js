// create-foliwake --template <demo>: a demo of the showroom, taken out of the archive of its repository. The archives
// come from `git archive`, served by a local server. Here: what a reader gets; hostile archives are in
// create-demo-unpack.test.js, and the demos as they are in create-showroom-checkout.test.js.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { runCli } from './helpers/cli.js';
import {
  CREATE_VERSION,
  KEY,
  git,
  json,
  plainIO,
  projectFiles,
  runCreate,
  starters,
  terminalIO,
  tree,
  workspaces,
} from './helpers/create.js';
import { archiveOf, serve } from './helpers/showroom.js';

const TIMEOUT = { timeout: 60_000 };
const LONG_NAME = `${'long-'.repeat(22)}name.txt`; // over 100 characters: Git writes it into a pax header
const LISTEN = '[Listen to this chapter](./audio/one.mp3)';
/** Pages of the site, whose addresses only look like the folder of the recordings. */
const NAVIGATION = ['[Audio](audio)', '[News](audio/news)'];
const ws = workspaces(after);

async function writeDemo(root, name, changes) {
  const files = await projectFiles({ template: 'minimal', target: `/x/${name}`, siteId: name });
  const all = new Map(files.map((file) => [file.path, file.bytes]));
  for (const [file, text] of Object.entries(changes)) all.set(file, text);
  for (const [file, bytes] of all) {
    const target = path.join(root, 'demos', name, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
}

/** A lockfile as npm writes it, with the name the demo had before it came into the showroom. */
const LOCKFILE = {
  name: 'old-name',
  lockfileVersion: 3,
  packages: { '': { name: 'old-name', license: 'CC0-1.0' }, 'node_modules/one': { version: '1.0.0' } },
};
const TOO_LONG = 'n'.repeat(41); // a template's name has at most 40 characters

/** Structured content: a model, a collection of it read from a table of the pages, and the setting that reads it. */
const LINK_MODEL = {
  schema: 'foliwake-model/1',
  label: { en: 'Link' },
  key: 'id',
  fields: [
    { name: 'id', type: 'string', public: true, pattern: '^[a-z][a-z0-9-]*$' },
    { name: 'label', type: 'string', required: true, public: true },
    { name: 'href', type: 'url', required: true, public: true },
  ],
  display: { label: 'label', href: 'href' },
};
const LINKS = {
  schema: 'foliwake-collection/1',
  model: 'link',
  from: { source: 'content', path: 'data/links.json' },
  rows: { acknowledge: 'every row of links is public' },
};
const LINK_ROWS = [{ id: 'home', label: 'Home', href: 'https://example.org/' }];

/** The demo's own configuration with `collections: {}` on its site. */
async function withCollectionsSetting(name) {
  const [config] = (await projectFiles({ template: 'minimal', target: `/x/${name}`, siteId: name })).filter(
    (file) => file.path === 'foliwake.config.json',
  );
  const parsed = JSON.parse(config.bytes);
  parsed.sites[0].collections = {};
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

const page = (paragraphs) => `---\nid: home\ntitle: Home\n---\n\n${paragraphs.join('\n\n')}\n`;

/** A repository with three demos, and one folder that may not be taken: it has no template.json. */
async function makeShowroom(w) {
  const root = path.join(w.dir, 'showroom');
  await writeDemo(root, 'story', {
    'template.json': '{ "leaveOut": ["content/audio"], "note": "The recordings are not for reuse." }',
    'content/index.md': page(['# One', LISTEN, ...NAVIGATION, 'Text with [a link](./notes.md).', LISTEN]),
    'content/notes.md': page(['# Notes']),
    'content/audio/one.mp3': 'a recording',
    'content/audio/one.mp3.source.json': '{}',
    'content/audio-notes.txt': 'beside the folder that is left out',
    'HOW-IT-IS-MADE.md': '# How\n',
    'AGENTS.md': '# Story\n\nKeep the recordings out.\n',
    '.agents/skills/foliwake-authoring/SKILL.md': 'an old copy',
    '.agents/skills/foliwake-authoring/references/old.md': 'gone in the engine',
    'package-lock.json': JSON.stringify(LOCKFILE),
    [LONG_NAME]: 'long',
  });
  await writeDemo(root, 'plain', { 'template.json': '{}' });
  await writeDemo(root, 'broken', { 'template.json': '{}', 'components/note/note.json': '{ "fields": 1 }' });
  await writeDemo(root, 'tables', {
    'template.json': '{}',
    'foliwake.config.json': await withCollectionsSetting('tables'),
    'models/link.json': JSON.stringify(LINK_MODEL, null, 2),
    'collections/links.json': JSON.stringify(LINKS, null, 2),
    'content/data/links.json': JSON.stringify(LINK_ROWS),
  });
  await writeDemo(root, 'broken-model', {
    'template.json': '{}',
    'foliwake.config.json': await withCollectionsSetting('broken-model'),
    'models/link.json': JSON.stringify({ ...LINK_MODEL, key: 'missing' }),
    'collections/links.json': JSON.stringify(LINKS),
  });
  await writeDemo(root, 'unfinished', {});
  await writeDemo(root, TOO_LONG, { 'template.json': '{}' });
  git(root, w.env, 'init', '-q');
  git(root, w.env, 'add', '.');
  git(root, w.env, 'commit', '-q', '-m', 'demos');
  return { archive: archiveOf(root, w.env), commit: git(root, w.env, 'rev-parse', 'HEAD') };
}

describe('create --template <demo>', () => {
  let server;
  let commit;
  /** A workspace whose create reads this showroom. */
  const reader = async () => {
    const w = await ws();
    return { ...w, env: { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address } };
  };

  before(async () => {
    const showroom = await makeShowroom(await ws());
    commit = showroom.commit;
    server = await serve(showroom.archive);
  });
  after(() => server?.close());

  test('one request; the folder names the project; a first commit; what to do next', TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    const requests = server.requests.length;
    assert.equal(await runCreate({ folder: 'my-story', template: 'story' }, run.io), 0, run.err());
    assert.equal(server.requests.length, requests + 1);
    const target = path.join(w.cwd, 'my-story');
    assert.equal(json(path.join(target, 'package.json')).name, 'my-story');
    assert.equal(json(path.join(target, 'foliwake.config.json')).sites[0].id, 'my-story');
    const lock = json(path.join(target, 'package-lock.json'));
    const root = { ...LOCKFILE.packages[''], name: 'my-story' };
    assert.deepEqual(lock, { ...LOCKFILE, name: 'my-story', packages: { ...LOCKFILE.packages, '': root } });
    assert.equal(await readFile(path.join(target, LONG_NAME), 'utf8'), 'long');
    const madeFrom = `demo story, foliwake-showroom ${commit.slice(0, 7)}`;
    const subject = `Create the site with create-foliwake ${CREATE_VERSION} (${madeFrom})`;
    assert.equal(git(target, w.env, 'log', '-1', '--format=%s'), subject);
    assert.equal(git(target, w.env, 'status', '--porcelain'), '');
    const lines = run.out().split('\n');
    assert.equal(run.err(), 'create-foliwake: downloading the demo story from the Foliwake showroom …\n');
    assert.equal(lines[2], `Created my-story (${madeFrom}, create-foliwake ${CREATE_VERSION}).`);
    assert.deepEqual(lines.slice(3, 5), [
      'Left out of your copy: content/audio.',
      'Note: The recordings are not for reuse.',
    ]);
    const next = lines.slice(lines.indexOf('Next:'));
    assert.equal(next[1], '  cd my-story');
    assert.match(next[2], /^ {2}npx foliwake dev --watch /);
    assert.match(next[3], /^ {2}HOW-IT-IS-MADE\.md /);
  });

  test('what is left out: the paths, the lines that only link them, and template.json', TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    assert.equal(await runCreate({ folder: 'copy', template: 'story' }, run.io), 0, run.err());
    const target = path.join(w.cwd, 'copy');
    const files = await tree(target);
    assert.deepEqual(files.filter((file) => /audio|template\.json/.test(file)), ['content/audio-notes.txt']);
    const index = await readFile(path.join(target, 'content', 'index.md'), 'utf8');
    assert.equal(index, page(['# One', ...NAVIGATION, 'Text with [a link](./notes.md).']));
  });

  test("the agent skill of this package replaces the demo's copy; its AGENTS.md gets one section", TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    assert.equal(await runCreate({ folder: 'copy', template: 'story', git: false }, run.io), 0, run.err());
    const target = path.join(w.cwd, 'copy');
    const skill = (await starters.agentSkillFiles()).map(([file]) => file);
    assert.deepEqual((await tree(target)).filter((file) => file.startsWith('.agents/')), skill);
    for (const [file, bytes] of await starters.agentSkillFiles()) {
      assert.deepEqual(await readFile(path.join(target, file)), bytes, file);
    }
    const agents = await readFile(path.join(target, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith('# Story\n\nKeep the recordings out.\n\n## Foliwake pages and blocks\n'), agents);
    assert.equal(agents.split('## Foliwake pages and blocks').length, 2);
    const plain = path.join(w.cwd, 'plain');
    assert.equal(await runCreate({ folder: 'plain', template: 'plain', git: false }, plainIO(w.cwd, w.env).io), 0);
    const plainAgents = await readFile(path.join(plain, 'AGENTS.md'), 'utf8');
    assert.equal(plainAgents.split('## Foliwake pages and blocks').length, 2, 'a demo that already sends agents there');
  });

  test('--site and --no-git hold for a demo; one that leaves nothing out says nothing about it', TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    const request = { folder: 'copy', template: 'plain', site: 'shop', git: false };
    assert.equal(await runCreate(request, run.io), 0, run.err());
    const target = path.join(w.cwd, 'copy');
    assert.equal(json(path.join(target, 'foliwake.config.json')).sites[0].id, 'shop');
    assert.ok(!existsSync(path.join(target, '.git')));
    assert.doesNotMatch(run.out(), /Left out|Note:|HOW-IT-IS-MADE/);
  });

  test('an unknown name is answered with the names there are, and nothing is written', TIMEOUT, async () => {
    const w = await reader();
    for (const template of ['big', 'unfinished']) {
      await assert.rejects(runCreate({ folder: 'x', template }, plainIO(w.cwd, w.env).io), {
        message:
          `Unknown template "${template}": use minimal, examples, or a demo ` +
          '(broken, broken-model, plain, story, tables). Nothing was written.',
      });
    }
    assert.deepEqual(await readdir(w.cwd), []);
  });

  test('a demo that fails the checks is reported, not written', TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    assert.equal(await runCreate({ folder: 'x', template: 'broken' }, run.io), 1);
    assert.match(run.err(), /\nThe demo broken fails the checks of create-foliwake .*nothing was written/);
    assert.match(run.err(), /components\/note\/note\.json/);
    assert.deepEqual(await readdir(w.cwd), []);
  });

  test('`collections: {}` is kept; models/ and collections/ are copied as code', TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    assert.equal(await runCreate({ folder: 'my-tables', template: 'tables' }, run.io), 0, run.err());
    const target = path.join(w.cwd, 'my-tables');
    const site = json(path.join(target, 'foliwake.config.json')).sites[0];
    assert.deepEqual([site.id, site.collections], ['my-tables', {}]);
    assert.deepEqual(json(path.join(target, 'models/link.json')), LINK_MODEL);
    assert.deepEqual(json(path.join(target, 'collections/links.json')), LINKS);
    assert.deepEqual(json(path.join(target, 'content/data/links.json')), LINK_ROWS);
    const committed = git(target, w.env, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    assert.ok(committed.includes('models/link.json') && committed.includes('collections/links.json'));
    assert.equal(git(target, w.env, 'status', '--porcelain'), '');
  });

  test('a demo whose model fails the checks is reported, not written', TIMEOUT, async () => {
    const w = await reader();
    const run = plainIO(w.cwd, w.env);
    assert.equal(await runCreate({ folder: 'x', template: 'broken-model' }, run.io), 1);
    assert.match(run.err(), /\nThe demo broken-model fails the checks of create-foliwake .*nothing was written/);
    assert.match(run.err(), /models\/link\.json/);
    assert.deepEqual(await readdir(w.cwd), []);
  });

  test('--react, --storybook and --install are refused before anything is downloaded', TIMEOUT, async () => {
    const w = await reader();
    const requests = server.requests.length;
    for (const flag of ['react', 'storybook', 'install']) {
      await assert.rejects(runCreate({ template: 'story', [flag]: true }, plainIO(w.cwd, w.env).io), {
        message: `--${flag} is for the built-in templates (minimal, examples); the demo "story" comes as it is.`,
      });
    }
    assert.equal(server.requests.length, requests);
  });

  test('a terminal is not asked about React and Storybook for a demo', TIMEOUT, async () => {
    const w = await reader();
    const term = terminalIO(w.cwd, w.env, [
      [/Project folder/, KEY.enter],
      [/Git repository/, KEY.enter],
    ]);
    assert.equal(await runCreate({ template: 'story' }, term.io), 0, term.err() + term.screen());
    assert.doesNotMatch(term.screen(), /React support|Storybook/);
  });

  test('a folder that is not empty: the same rules as for a built-in template', TIMEOUT, async () => {
    const w = await reader();
    const target = path.join(w.cwd, 'site');
    await mkdir(target);
    await writeFile(path.join(target, 'site.yaml'), 'mine');
    const create = (existing) => runCreate({ folder: 'site', template: 'story', existing }, plainIO(w.cwd, w.env).io);
    await assert.rejects(create(undefined), /site is not empty/);
    await assert.rejects(create('keep'), /site already has site\.yaml/);
    assert.deepEqual(await readdir(target), ['site.yaml']);
    assert.equal(await create('clear'), 0);
    assert.notEqual(await readFile(path.join(target, 'site.yaml'), 'utf8'), 'mine');
  });

  test('the built-in templates ask for nothing from the network', TIMEOUT, async () => {
    const w = await reader();
    const requests = server.requests.length;
    for (const template of ['minimal', 'examples']) {
      assert.equal(await runCreate({ folder: template, template }, plainIO(w.cwd, w.env).io), 0);
    }
    assert.equal(server.requests.length, requests);
  });

  test('`foliwake create` takes a demo too', TIMEOUT, async () => {
    const w = await reader();
    const args = ['create', 'my-story', '--template', 'story', '--no-interactive', '--no-connect'];
    const run = await runCli(args, { env: w.env, cwd: w.cwd });
    assert.equal(run.code, 0, run.stdout + run.stderr);
    assert.equal(json(path.join(w.cwd, 'my-story', 'package.json')).name, 'my-story');
    const refused = await runCli(['create', 'x', '--template', 'story', '--react'], { env: w.env, cwd: w.cwd });
    assert.equal(refused.code, 2);
  });
});

// `foliwake asset unused`: the items that neither the site (helpers/fake-catalog.js) nor the working files here
// (fixtures/engine-cli.mjs) name. What was checked is told above the list, an incomplete answer is exit 1, and nothing
// ever says that an item may be deleted.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assetHome, writeFiles } from './helpers/asset-project.js';
import { runCli } from './helpers/cli.js';
import { SITE, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

const ENGINE_BIN = fileURLToPath(new URL('./fixtures/engine-cli.mjs', import.meta.url));
const KB = 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const at = (name) => ({ name, file: 'content/a.md', line: 9, page: { id: 'a', path: '/a' } });
const daysAgo = (days) => new Date(Date.now() - days * DAY_MS).toISOString();

describe('foliwake asset unused', { timeout: 300_000 }, () => {
  let api;
  let home;
  let project;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
    project = await home.folder({});
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });

  const catalog = () => api.state.catalog;
  /** An item whose current version is of that size and time. */
  function put(path, bytes, { ext = 'png', when = '2025-03-04T09:00:00Z', ...more } = {}) {
    catalog().put(path, [{ sha256: sha256Of(path), ext, bytes, ...more }]);
    catalog().find(path).versions[0].at = when;
  }
  beforeEach(() => {
    api.reset();
    put('signs/arm', 2 * KB);
    put('signs/map', 30 * KB);
    put('manuals/engine', 5 * KB, { ext: 'fwdl', original: 'pdf' });
    put('signs/shown', KB);
    catalog().shown['signs/shown'] = [{ id: 'a', live: true }];
  });

  /** With an engine whose working files name `named`; undefined: one that cannot say. */
  function unused(named = {}, args = [], { cwd = project.cwd, env: more = {} } = {}) {
    const env = { ...home.env, ...more, ...(named === null ? {} : { FAKE_NAMED: JSON.stringify(named) }) };
    return runCli(['asset', 'unused', ...args], { cwd, env, bin: ENGINE_BIN });
  }
  const pathsOf = ({ json }) => json.candidates.map(({ path }) => path);

  test('the text: what was checked, the largest first, new ones apart, and what was not looked at', async () => {
    put('signs/new', 40 * KB, { when: daysAgo(1) });
    const run = await unused();
    assert.equal(run.code, 0, run.stderr);
    const expected = [
      'Checked pages of site docs:',
      '  live: 3 pages',
      '  preview: 4 pages',
      '  working files here: 5 pages',
      '',
      'No references found in the checked pages: 4 items, the largest first',
      '  signs/map       image       30.0 KB  2025-03-04',
      '  manuals/engine  file (pdf)  5.0 KB   2025-03-04',
      '  signs/arm       image       2.0 KB   2025-03-04',
      '',
      'New, with a current version of the last 7 days: the page may not be previewed yet:',
      `  signs/new       image       40.0 KB  ${daysAgo(1).slice(0, 10)}`,
    ];
    assert.equal(run.stdout.split('\n').slice(0, expected.length).join('\n'), expected.join('\n'));
    assert.match(run.stdout, /^Current versions together: 77\.0 KB\. That is not the space they take/m);
    assert.match(run.stdout, /^Not looked at: data fields, .*former releases\./m);
    assert.match(run.stdout, /`foliwake asset usage <name> --site docs --server http/);
    assert.doesNotMatch(run.stdout, /asset trash|delete|remove/i);
  });

  test('--json: a stable shape that never says an item may go', async () => {
    const run = await unused({ named: [at('manuals/engine'), at('signs/arn')] }, ['--json']);
    const { candidates, checked, ...rest } = run.json;
    assert.deepEqual(rest, {
      ...{ site: SITE, server: api.origin, complete: true, total: 3, namedHere: 1, bytes: 32 * KB },
      notChecked: [
        ...['data-fields', 'collection-and-model-files', 'narration-files', 'site-code', 'branch-previews'],
        ...['sources-never-previewed', 'drafts-of-others', 'former-releases'],
      ],
      safeToDelete: false,
    });
    assert.deepEqual(candidates[0], {
      ...{ id: catalog().find('signs/map').id, path: 'signs/map', kind: 'image', title: 'signs/map', original: null },
      current: { n: 1, bytes: 30 * KB, at: '2025-03-04T09:00:00Z' },
      isNew: false,
    });
    assert.deepEqual(checked, {
      live: { state: 'read', release: 'sr_live', pages: 3 },
      preview: { state: 'read', release: 'sr_preview', pages: 4 },
      working: { state: 'read', pages: 5, unknownNames: ['signs/arn'], unread: [], elsewhere: [], unproven: null },
    });
  });

  test('what the working files name is left out: by its name, a former one and ~<id>', async () => {
    catalog().find('signs/map').aliases.push('signs/old-map');
    const named = [at('signs/old-map'), at(`~${catalog().find('signs/arm').id}`), at(' manuals/engine ')];
    const run = await unused({ named }, ['--json']);
    assert.deepEqual([run.code, pathsOf(run), run.json.namedHere], [0, [], 3]);
    const text = await unused({ named });
    assert.match(text.stdout, /^No references found in the checked pages: no such item\.$/m);
  });

  test('a name that no item can have does not spoil the question, and is told', async () => {
    const run = await unused({ named: [at('Signs/Arm'), at('signs/map@2'), at('signs/arm')] });
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^2 names in the working files here lead to no item, .*`foliwake asset check` tells/m);
    const { input } = catalog().requests.find(({ name }) => name === 'media.resolve');
    assert.deepEqual(input.names, ['signs/arm']);
  });

  test('many names are asked for in batches', async () => {
    const named = Array.from({ length: 450 }, (_, index) => at(`some/name-${index}`));
    const run = await unused({ named: [...named, at('signs/map')] }, ['--json']);
    assert.deepEqual(pathsOf(run), ['manuals/engine', 'signs/arm']);
    const sizes = catalog().requests.filter(({ name }) => name === 'media.resolve');
    assert.equal(sizes.length, 3);
  });

  test('--folder, --type and --tag narrow the question', async () => {
    catalog().find('signs/map').tags = ['road'];
    const args = ['--folder', 'signs', '--type', 'image', '--tag', 'road', '--json'];
    assert.deepEqual(pathsOf(await unused({}, args)), ['signs/map']);
    const { input } = catalog().requests.find(({ name }) => name === 'media.unused');
    assert.deepEqual(input, { site: SITE, folder: 'signs', kind: 'image', tags: ['road'] });
    assert.equal((await unused({}, ['--type', 'nonsense'])).code, 2);
  });

  for (const [channel, title] of Object.entries({ live: 'the live site', preview: 'the preview' })) {
    test(`${title} cannot be read: no list at all`, async () => {
      catalog().releases[channel] = { state: 'unread', release: 'sr_bad', pages: null };
      const run = await unused();
      assert.equal(run.code, 1);
      assert.match(run.stdout, new RegExp(`^  ${channel}: could not be read \\(sr_bad\\)$`, 'm'));
      assert.match(
        run.stdout,
        new RegExp(`\nNo list: ${title} could not be read, and any item may be used there\\.\n$`),
      );
      assert.doesNotMatch(run.stdout, /signs\/|No references found/);
      const { json } = await unused({}, ['--json']);
      assert.deepEqual([json.candidates, json.total, json.complete], [[], null, false]);
      assert.equal(json.notChecked[0], channel);
    });
  }

  test('a site without pages: no pages were checked, and no list as if that meant something', async () => {
    const none = { state: 'none', release: null, pages: null };
    catalog().releases = { live: none, preview: none };
    const run = await unused();
    assert.equal(run.code, 1);
    assert.match(run.stdout, /^ {2}live: there is none yet$/m);
    assert.match(run.stdout, /\nNo list: the site has no page yet, .* no pages were checked\.\n$/);
    const { json } = await unused({}, ['--json']);
    assert.deepEqual([json.candidates, json.total, json.complete], [[], null, false]);
  });

  test('one release alone is enough', async () => {
    catalog().releases.live = { state: 'none', release: null, pages: null };
    assert.equal((await unused()).code, 0);
  });

  test('a cut list: how many there are, and how to narrow it', async () => {
    catalog().unusedMax = 2;
    const run = await unused({ named: [at('signs/arm')] });
    assert.equal(run.code, 1);
    assert.match(run.stdout, /^This list is cut: 3 items are on no page .* names the 2 .* Narrow it with --folder/m);
    const { json } = await unused({}, ['--json']);
    assert.deepEqual([json.total, json.candidates.length, json.complete], [3, 2, false]);
  });

  // [what, the names the engine gives, the reason]
  const UNREAD = [
    ['an engine that is older', null, 'older-engine'],
    ['no project here', { refuses: 'CONFIG_REQUIRED' }, 'no-project'],
    ['a project that is refused', { refuses: 'CONFIG_UNTRUSTED' }, 'failed'],
  ];
  for (const [what, named, reason] of UNREAD) {
    test(`${what}: the list is no sure one, and exit 1`, async () => {
      const run = await unused(named);
      assert.equal(run.code, 1);
      assert.match(run.stdout, /^ {2}working files here: not looked at, /m);
      assert.match(run.stdout, /^Not all working files here were read, so they may name an item below\.\n\nNo ref/m);
      const { json } = await unused(named, ['--json']);
      assert.deepEqual([json.checked.working.reason, json.complete], [reason, false]);
      assert.equal(json.notChecked[0], 'working-files');
    });
  }

  test('without the engine the same; --content needs it', async () => {
    const run = await project.asset(['unused', '--json']);
    assert.deepEqual([run.code, run.json.checked.working.reason], [1, 'no-engine']);
    assert.equal((await project.asset(['unused', '--content', 'x'])).code, 2);
  });

  test('a page that was not read is named; a source elsewhere is too, and leaves the answer whole', async () => {
    const unread = [{ file: 'x.md', line: null, why: 'The file is not valid UTF-8.' }];
    const run = await unused({ unread });
    assert.equal(run.code, 1);
    assert.match(run.stdout, /5 pages, and not read:\n {4}x\.md {2}The file is not valid UTF-8\./);
    const elsewhere = await unused({ elsewhere: [{ source: 'drive', plugin: 'google-docs' }] });
    assert.equal(elsewhere.code, 0);
    assert.match(elsewhere.stdout, /^ {2}Not looked at, .* source drive \(google-docs\)\.$/m);
  });

  describe('whose files they are', () => {
    const named = { named: [at('signs/map')] };
    const linkTo = (server, site) => ({ '.foliwake/connection.json': JSON.stringify({ server, site, org: 'acme' }) });
    const projects = {};
    before(async () => {
      const make = (files) => home.folder({ 'foliwake.config.json': '{}', ...files }, { linked: false });
      projects.own = await make(linkTo(api.origin, SITE));
      projects.site = await make(linkTo(api.origin, 'shop'));
      projects.server = await make(linkTo('https://other.example', SITE));
      projects.alone = await make({});
      projects.secret = await make(linkTo('https://me:hunter2@cms.example/?key=hunter2', SITE));
      projects.broken = await make(linkTo('https://me:hunter2@bad host', SITE));
    });
    const REASONS = {
      ...{ site: 'other-site', server: 'other-site', alone: 'no-link', secret: 'no-link', broken: 'no-link' },
    };
    const configOf = (name) => path.join(projects[name].cwd, 'foliwake.config.json');
    const target = ['--site', SITE, '--server'];

    // The project that the engine reads: that of this folder, of a flag, or of the environment.
    const WAYS = {
      'this folder': (name) => ({ cwd: projects[name].cwd }),
      '--config': (name) => ({ cwd: projects.own.cwd, args: ['--config', configOf(name)] }),
      FOLIWAKE_CONFIG: (name) => ({ cwd: projects.own.cwd, env: { FOLIWAKE_CONFIG: configOf(name) } }),
    };
    for (const [way, by] of Object.entries(WAYS)) {
      for (const [name, reason] of Object.entries(REASONS)) {
        test(`${way} is a project that is not of the site (${name}): left out, and never sure`, async () => {
          const { cwd, args = [], env } = by(name);
          for (const more of [[], ['--content', 'pages']]) {
            const words = [...target, api.origin, ...args, ...more];
            const run = await unused(named, [...words, '--json'], { cwd, env });
            const { complete, namedHere, checked } = run.json;
            assert.deepEqual([run.code, complete, namedHere], [1, false, 1]);
            assert.equal(checked.working.unproven.reason, reason);
            const text = await unused(named, words, { cwd, env });
            assert.doesNotMatch(run.stdout + run.stderr + text.stdout + text.stderr, /hunter2/);
            assert.match(text.stdout, /^ {2}working files here: 5 pages, not proven to be of this site$/m);
            assert.match(text.stdout, /^The working files here are not proven to be of this site: .*\n\nNo ref/m);
          }
        });
      }
      test(`${way} is a project of the site: counted`, async () => {
        const { args = [], env } = by('own');
        const { json, code } = await unused(named, [...target, api.origin, ...args, '--json'], {
          cwd: way === 'this folder' ? projects.own.cwd : projects.site.cwd,
          env,
        });
        assert.deepEqual([code, json.complete, json.namedHere], [0, true, 1]);
      });
    }

    test('an engine that cannot say which project it reads proves nothing', async () => {
      const { json, code } = await unused({ ...named, noProjects: true }, ['--json']);
      assert.deepEqual([code, json.checked.working.unproven.reason, json.complete], [1, 'older-engine', false]);
    });

    test('a link with a bad address is refused without its text, by every command that reads it', async () => {
      for (const name of ['secret', 'broken']) {
        const { cwd } = projects[name];
        for (const args of [['unused'], ['check'], ['usage', 'signs/map'], ['ls', '--json']]) {
          const run = await runCli(['asset', ...args], {
            cwd,
            env: { ...home.env, FAKE_NAMED: '{}' },
            bin: ENGINE_BIN,
          });
          assert.ok([1, 2].includes(run.code), run.stdout);
          assert.doesNotMatch(run.stdout + run.stderr, /hunter2/, args.join(' '));
        }
        const relink = await runCli(['site', 'link', SITE, '--server', api.origin], { cwd, env: home.env });
        assert.doesNotMatch(relink.stdout + relink.stderr, /hunter2/);
        const unlink = await runCli(['site', 'unlink', '--json'], { cwd, env: home.env });
        assert.deepEqual([unlink.code, unlink.json.unlinked], [0, { server: null, site: SITE }]);
        assert.doesNotMatch(unlink.stdout + unlink.stderr, /hunter2/);
        await writeFiles(cwd, linkTo('https://me:hunter2@cms.example', SITE));
        const text = await runCli(['site', 'unlink'], { cwd, env: home.env });
        assert.match(text.stdout, /on a server without a valid address/);
        assert.doesNotMatch(text.stdout + text.stderr, /hunter2/);
      }
    });
  });

  describe('an answer that cannot be believed is a failure, not a list', () => {
    const release = (more) => ({ state: 'read', release: 'sr_live', pages: 3, ...more });
    // [what, how the answer is changed, the part that is named]
    const UNUSED = [
      ['a state nobody knows', (data) => (data.live = release({ state: 'partly' })), 'live'],
      ['a release without its state', (data) => delete data.preview.state, 'preview'],
      ['a release that was read, without its pages', (data) => (data.live = release({ pages: null })), 'live'],
      ['no release that has pages', (data) => (data.live = release({ state: 'none' })), 'live'],
      ['no items', (data) => delete data.items, 'items'],
      ['an item without its id', (data) => delete data.items[0].id, 'items'],
      ['an item without a size', (data) => delete data.items[0].current.bytes, 'items'],
      ['an item with no time', (data) => (data.items[0].current.at = 'yesterday'), 'items'],
      ['an item twice', (data) => (data.items[1] = data.items[0]), 'items'],
      ['more items than were named, and complete', (data) => (data.total += 1), 'complete'],
      ['fewer items than were named', (data) => (data.total -= 1), 'total'],
      ['all items, and not complete', (data) => (data.complete = false), 'complete'],
      ['no total', (data) => delete data.total, 'total'],
      ['no total for releases that were read', (data) => (data.total = null), 'total'],
      ['a size that is not the sum', (data) => (data.bytes += 1), 'bytes'],
      [
        'items beside a release that was not read',
        (data) => Object.assign(data, { live: release({ state: 'unread', pages: null }), total: null, bytes: null }),
        'complete',
      ],
    ];
    for (const [what, change, part] of UNUSED) {
      test(what, async () => {
        catalog().alter = (name, data) => {
          if (name === 'media.unused') change(data);
          return data;
        };
        const run = await unused({}, ['--json']);
        assert.deepEqual([run.code, run.json.candidates], [1, undefined], run.stdout);
        assert.equal(run.json.error.code, 'SERVER_ANSWER_INVALID');
        assert.match(run.stderr, new RegExp(`about the media catalog without a usable "${part}"`));
      });
    }

    const RESOLVED = [
      ['a name without the word of its item', (data) => delete data.names[0].item],
      ['an item without its id', (data) => delete data.names[0].item.id],
      ['an item with a wrong id', (data) => (data.names[0].item.id = 7)],
      ['another item for an id', (data) => (data.names[0].item.id = catalog().find('signs/arm').id)],
      ['a name twice', (data) => data.names.push({ ...data.names[0], item: null })],
      ['no names', (data) => delete data.names],
    ];
    for (const [what, change] of RESOLVED) {
      test(`of a name: ${what}`, async () => {
        catalog().alter = (name, data) => {
          if (name === 'media.resolve') change(data);
          return data;
        };
        const run = await unused({ named: [at(`~${catalog().find('signs/map').id}`)] }, ['--json']);
        assert.deepEqual([run.code, run.json.error?.code], [1, 'SERVER_ANSWER_INVALID'], run.stdout);
      });
    }

    // [what, the name in the working files]
    const LISTED = [
      ['its path', () => 'signs/map'],
      ['~<id>', () => `~${catalog().find('signs/map').id}`],
    ];
    for (const [what, nameOf] of LISTED) {
      test(`an item of the list that ${what} does not find a moment later: run it again`, async () => {
        catalog().alter = (name, data) => {
          if (name === 'media.resolve') data.names[0].item = null;
          return data;
        };
        const named = [at(nameOf())];
        const run = await unused({ named });
        assert.deepEqual([run.code, run.stdout], [1, '']);
        assert.match(run.stderr, /said two different things of one name: .* Run the command again\./);
        const { json } = await unused({ named }, ['--json']);
        assert.deepEqual([Object.keys(json), Object.keys(json.error)], [['error'], ['problem']]);
      });
    }

    test('its path means another item a moment later: the same', async () => {
      const { id } = catalog().find('signs/arm');
      catalog().alter = (name, data) => {
        if (name === 'media.resolve') data.names[0].item.id = id;
        return data;
      };
      assert.equal((await unused({ named: [at('signs/map')] })).code, 1);
    });

    test('two rows that say the same of one name are right', async () => {
      catalog().alter = (name, data) => {
        if (name === 'media.resolve') data.names.push(structuredClone(data.names[0]));
        return data;
      };
      assert.equal((await unused({ named: [at('signs/map')] })).code, 0);
    });

    test('what a newer server adds is passed over', async () => {
      catalog().alter = (name, data) => (name === 'media.unused' ? { ...data, more: 1 } : data);
      assert.equal((await unused()).code, 0);
    });
  });

  test('~<id> is looked up like every name: one of no item and a malformed one are told', async () => {
    const gone = `~as_${'z'.repeat(20)}`;
    const known = `~${catalog().find('signs/map').id}`;
    const run = await unused({ named: [at(gone), at('~bad'), at(known)] }, ['--json']);
    assert.deepEqual([run.code, run.json.namedHere, run.json.checked.working.unknownNames], [0, 1, [gone, '~bad']]);
    const { input } = catalog().requests.find(({ name }) => name === 'media.resolve');
    assert.deepEqual(input.names, [gone, known]);
  });

  test('a cut list whose items are all named here does not say that there is none', async () => {
    catalog().unusedMax = 2;
    catalog().find('signs/arm').versions[0].at = '2024-03-04T09:00:00Z';
    catalog().find('signs/map').versions[0].at = '2024-03-05T09:00:00Z';
    const run = await unused({ named: [at('signs/arm'), at('signs/map')] });
    assert.equal(run.code, 1);
    assert.match(
      run.stdout,
      /^The working files here name all 2 items that the server named\. 1 more were not told\.$/m,
    );
    assert.doesNotMatch(run.stdout, /no such item/);
  });

  test('an older server: a plain message', async () => {
    const older = { code: 'PROCEDURE_UNKNOWN', category: 'not_found', message: 'Unknown.', retryable: false };
    catalog().intercept = (name) => (name === 'media.unused' ? older : undefined);
    const run = await unused();
    assert.deepEqual([run.code, run.stdout], [1, '']);
    assert.match(run.stderr, /cannot say which items no page shows: its Foliwake engine is older .* Update the server/);
    assert.match((await unused({}, ['--json'])).json.error.problem, /older than this command/);
  });

  test('names that cannot be looked up end the command without a list', async () => {
    const refused = { code: 'ROLE_FORBIDS', category: 'forbidden', message: 'No.', retryable: false };
    catalog().intercept = (name) => (name === 'media.resolve' ? refused : undefined);
    const run = await unused({ named: [at('signs/map')] }, ['--json']);
    assert.deepEqual([run.code, run.json.candidates, run.json.error.code], [1, undefined, 'ROLE_FORBIDS']);
  });
});

// `foliwake asset check`: what the engine says of each place (fixtures/engine-cli.mjs) as one entry for each wrong
// name, and a verdict and an exit code that are never better than what was looked at.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assetHome } from './helpers/asset-project.js';
import { runCli } from './helpers/cli.js';
import { SITE, startFilesApi } from './helpers/fake-files-api.js';

const ENGINE_BIN = fileURLToPath(new URL('./fixtures/engine-cli.mjs', import.meta.url));

const WORDS = {
  CONTENT_ASSET_UNKNOWN: ['error', 'There is no such item.', 'Did you mean `asset:signs/arm`?'],
  CONTENT_ASSET_TRASHED: ['error', 'It is in the trash.', 'Restore it: `foliwake asset restore signs/old`.'],
  CONTENT_IMAGE_ALT_MISSING: ['warning', 'Image has no alt text.', null],
  CONTENT_ASSET_UNCHECKED: ['warning', 'Nobody could be asked.', 'Sign in.'],
};
const wrong = (code, name, file, line) => {
  const [severity, message, fix] = WORDS[code];
  return { code, severity, name, file, line, column: 1, component: null, field: null, message, fix };
};
const NOT_ASKED = { file: 'a.md', line: 9, why: '"asset:x" was not checked: nobody could be asked what it means.' };
const BROKEN = { file: 'content/b.md', line: 12, why: 'Unknown block "nope".' };

describe('foliwake asset check', { timeout: 300_000 }, () => {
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

  /** With an engine that says this of the working files; undefined: one that does not know the question. */
  function check(references, args = [], { cwd = project.cwd, env = {} } = {}) {
    const said = references === undefined ? {} : { FAKE_REFERENCES: JSON.stringify(references) };
    return runCli(['asset', 'check', ...args], { cwd, env: { ...home.env, ...said, ...env }, bin: ENGINE_BIN });
  }
  const lastLine = ({ stdout }) => stdout.trimEnd().split('\n').at(-1);

  test('all is right: the verdict says of how much, and the engine is told the site and the server', async () => {
    const run = await check({});
    assert.equal(run.code, 0, run.stderr);
    const expected = [
      `7 references in 5 pages of the working files here, looked up by ${api.origin}.`,
      '',
      'All 7 references of 5 pages are right.',
      '',
    ];
    assert.equal(run.stdout, expected.join('\n'));
    assert.ok(run.stderr.includes(`local: assetReferences {"site":"${SITE}","server":"${api.origin}"}`), run.stderr);
    assert.match(run.stderr, /^Site docs on /m);
  });

  test('one entry for a wrong name with its places; errors, then warnings, then former names', async () => {
    const alt = wrong('CONTENT_IMAGE_ALT_MISSING', 'signs/plain', 'content/a.md', 3);
    const many = Array.from({ length: 40 }, (_, at) => wrong('CONTENT_ASSET_UNKNOWN', 'signs/arn', `p/${at}.md`, 9));
    const trashed = wrong('CONTENT_ASSET_TRASHED', 'signs/old', 'content/a.md', 5);
    const former = [{ name: 'signs/former', path: 'signs/arm', file: 'content/a.md', line: 7 }];
    const said = { problems: [alt, many[0], many[0], ...many.slice(1), trashed], former };
    const run = await check(said);
    assert.equal(run.code, 1);
    const expected = [
      `7 references in 5 pages of the working files here, looked up by ${api.origin}.`,
      '',
      '✗ asset:signs/arn  [CONTENT_ASSET_UNKNOWN]',
      '    There is no such item.',
      '    → Did you mean `asset:signs/arm`?',
      ...[0, 1, 2, 3, 4].map((at) => `    p/${at}.md:9`),
      '    and 35 more',
      '',
      '✗ asset:signs/old  [CONTENT_ASSET_TRASHED]',
      '    It is in the trash.',
      `    → Restore it: \`foliwake asset restore signs/old --site docs --server ${api.origin}\`.`,
      '    content/a.md:5',
      '',
      '⚠ asset:signs/plain  [CONTENT_IMAGE_ALT_MISSING]',
      '    Image has no alt text.',
      '    content/a.md:3',
      '',
      'ℹ asset:signs/former is a former name, and works. The present one: asset:signs/arm',
      '    content/a.md:7',
      '',
      '2 problems in 42 places, 1 warning.',
      '',
    ];
    assert.equal(run.stdout, expected.join('\n'));
    const { json } = await check(said, ['--json']);
    assert.deepEqual(
      json.problems.map(({ name, places }) => [name, places.length]),
      [
        ['signs/arn', 41],
        ['signs/old', 1],
        ['signs/plain', 1],
      ],
    );
  });

  test('a former name of an item in the trash is not said to work', async () => {
    const former = [{ name: 'signs/old', path: 'signs/arm', file: 'a.md', line: 5 }];
    const run = await check({ problems: [wrong('CONTENT_ASSET_TRASHED', 'signs/old', 'a.md', 5)], former });
    assert.match(run.stdout, /^ℹ asset:signs\/old is a former name\. The present one: asset:signs\/arm$/m);
  });

  test('--json: a stable shape', async () => {
    const said = {
      problems: [wrong('CONTENT_ASSET_UNKNOWN', 'signs/arn', 'a.md', 9)],
      former: [{ name: 'signs/former', path: 'signs/arm', file: 'a.md', line: 7 }],
    };
    const { json, code } = await check(said, ['--json']);
    assert.equal(code, 1);
    assert.deepEqual(json, {
      ...{ site: SITE, server: api.origin, complete: true, state: 'read', pages: 5, references: 7 },
      catalog: { state: 'answered', by: api.origin },
      problems: [
        {
          ...{ code: 'CONTENT_ASSET_UNKNOWN', severity: 'error', name: 'signs/arn', message: 'There is no such item.' },
          fix: 'Did you mean `asset:signs/arm`?',
          places: [{ file: 'a.md', line: 9, column: 1, component: null, field: null }],
        },
      ],
      former: [{ name: 'signs/former', path: 'signs/arm', places: [{ file: 'a.md', line: 7 }] }],
      ...{ unread: [], elsewhere: [] },
    });
  });

  test('warnings and former names alone are exit 0, and the verdict still names the warnings', async () => {
    const run = await check({ problems: [wrong('CONTENT_IMAGE_ALT_MISSING', 'signs/plain', 'a.md', 3)] });
    assert.deepEqual([run.code, lastLine(run)], [0, 'All 7 references of 5 pages are right, with 1 warning.']);
  });

  test('pages without a name: said as that', async () => {
    const run = await check({ references: 0, catalog: { state: 'not-asked' } });
    assert.deepEqual([run.code, lastLine(run)], [0, 'No page here names an item of Media (5 pages read).']);
  });

  test('no page at all is no success, and a source that is elsewhere is named', async () => {
    const elsewhere = [{ source: 'drive', plugin: 'google-docs' }];
    const said = { pages: 0, references: 0, catalog: { state: 'not-asked' }, elsewhere };
    const run = await check(said);
    assert.deepEqual([run.code, lastLine(run)], [1, 'Not everything could be checked: no page was read here.']);
    assert.match(run.stdout, /not files here: source drive \(google-docs\)\./);
    assert.equal((await check(said, ['--json'])).json.complete, false);
  });

  test('nobody could be asked: why is told once, not at each name, and nothing is called right', async () => {
    const catalog = { state: 'unanswered', why: 'This computer is not signed in.', fix: 'Sign in: `foliwake login`.' };
    const problems = [wrong('CONTENT_ASSET_UNCHECKED', 'x', 'a.md', 9)];
    const said = { catalog, complete: false, problems, unread: Array(3).fill(NOT_ASKED) };
    const run = await check(said);
    assert.equal(run.code, 1);
    const expected = [
      '7 references in 5 pages of the working files here.',
      '',
      'Not checked:',
      '  Not looked up: 3 references. This computer is not signed in.',
      '    → Sign in: `foliwake login`.',
      '',
      'Not everything could be checked. No problem so far.',
      '',
    ];
    assert.equal(run.stdout, expected.join('\n'));
    const { json } = await check(said, ['--json']);
    assert.deepEqual([json.problems, json.unread.length, json.catalog], [[], 3, catalog]);
  });

  test('the files here are of another site: said with that site', async () => {
    const catalog = { state: 'other-site', site: 'shop', by: 'https://cms.example.com' };
    const run = await check({ catalog, complete: false, unread: [NOT_ASKED] });
    assert.equal(run.code, 1);
    assert.match(
      run.stdout,
      /Not looked up: 1 reference\. The working files here are of another site, shop \(https:\/\/cms\.example\.com\)\./,
    );
    assert.doesNotMatch(run.stdout, /nobody could be asked/);
    assert.match(lastLine(run), /^Not everything could be checked\./);
  });

  // [the flags, the variables, the command that is named]
  const PAGE_CHECKS = [
    [[], {}, '--config ./foliwake.config.json'],
    [[], { FOLIWAKE_CONFIG: '/etc/my site.json' }, "--config '/etc/my site.json'"],
    [['--config', 'x.json'], {}, '--config x.json'],
    [['--content', 'pages'], {}, '--content pages'],
  ];
  for (const [args, env, flags] of PAGE_CHECKS) {
    test(`other errors of pages are told with \`page check ${flags}\``, async () => {
      const unread = Array.from({ length: 12 }, (_, at) => ({ ...BROKEN, line: at + 1 }));
      const said = { complete: false, unread, problems: [wrong('CONTENT_ASSET_UNKNOWN', 'signs/arn', 'a.md', 9)] };
      const run = await check(said, args, { env });
      assert.equal(run.code, 1);
      assert.match(run.stdout, /^Not checked:\n {2}content\/b\.md:1 {2}Unknown block "nope"\./m);
      assert.match(run.stdout, /^ {2}and 2 more$/m);
      assert.ok(run.stdout.includes(`\`foliwake page check ${flags}\` tells the errors of the pages in full.`));
      assert.match(run.stdout, /^ {2}In a project with several sites it needs `--site docs` too\.$/m);
      const verdict = 'Not everything could be checked. So far: 1 problem in 1 place.';
      assert.equal(lastLine(run), verdict);
    });
  }

  // [what, what the engine says, the reason]
  const UNREAD = [
    ['an engine that is older', undefined, 'older-engine'],
    ['no project here', { refuses: 'CONFIG_REQUIRED' }, 'no-project'],
    ['a project that is refused', { refuses: 'CONFIG_UNTRUSTED' }, 'failed'],
  ];
  for (const [what, said, reason] of UNREAD) {
    test(`${what}: exit 1, and never "right"`, async () => {
      const run = await check(said);
      assert.deepEqual([run.code, lastLine(run)], [1, 'Nothing was checked.']);
      assert.match(run.stdout, /^Working files were not looked at: /);
      const { json, code } = await check(said, ['--json']);
      assert.deepEqual([json.state, json.reason, json.complete, code], ['unread', reason, false, 1]);
    });
  }

  test('a wrong call is exit 2: no site, and a flag that needs the engine', async () => {
    const alone = await home.folder({}, { linked: false });
    const unnamed = await check({}, [], { cwd: alone.cwd });
    assert.deepEqual([unnamed.code, /Name the site/.test(unnamed.stderr)], [2, true]);
    const refused = await project.asset(['check', '--content', 'content']);
    assert.deepEqual([refused.code, /--content needs the Foliwake engine/.test(refused.stderr)], [2, true]);
  });

  test('without a sign-in the engine is asked all the same, which says who could not answer', async () => {
    const run = await check({}, [], { env: { FOLIWAKE_TOKEN: '' } });
    assert.equal(run.code, 0, run.stderr);
  });
});

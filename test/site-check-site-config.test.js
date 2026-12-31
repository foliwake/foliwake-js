// site.yaml: strict parsing (ported from the engine's tests; reading it with the site code: site-check-site-code).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_SITE_CONFIG, parseSiteConfig } from '@foliwake/site-check/formats/site-config';
import { problemText } from './helpers/site-check.js';

const parse = (text) => parseSiteConfig(Buffer.from(text));

/** The problems of `text`, one per line; '' when the file is valid. */
const problemsOf = (text) => (parse(text).problems ?? []).map(problemText).join('\n');

/** Asserts each file is refused with a problem matching its pattern. */
function assertRefused(cases) {
  for (const [text, expected] of cases) {
    const { problems, config } = parse(text);
    assert.equal(config, undefined, text);
    assert.match(problems.map(problemText).join('\n'), expected, text);
  }
}

test('a valid file gives the default dialect; no authoring key gives no default', () => {
  assert.equal(parse('version: 1\nauthoring: blocks-v3\n').config.authoring, 'blocks-v3');
  assert.equal(parse('version: 1\nauthoring: blocks-v2\n').config.authoring, 'blocks-v2');
  assert.deepEqual(parse('version: 1\n').config, DEFAULT_SITE_CONFIG);
  assert.deepEqual(DEFAULT_SITE_CONFIG, {
    authoring: null,
    pageImage: null,
    delivery: { assetPrefix: null, csp: 'off' },
    externalLinks: [],
    blocks: null,
    headFields: [],
    head: null,
    chrome: null,
  });
  const blocks = 'version: 1\nblocks:\n  entry: scripts/blocks.js\n  contract: 2\n  eventPrefix: demo\n';
  assert.deepEqual(parse(blocks).config.blocks, { entry: 'scripts/blocks.js', contract: 2, eventPrefix: 'demo' });
});

test('`pageImage: first` is read; without the key it is off', () => {
  assert.equal(parse('version: 1\npageImage: first\n').config.pageImage, 'first');
  assert.equal(parse('version: 1\n').config.pageImage, null);
});

test('invalid files are refused, naming the problem', () => {
  assertRefused([
    ['authoring: blocks-v3\n', /version/],
    ['version: 2\nauthoring: blocks-v3\n', /version/],
    ['version: "1"\n', /version/],
    ['version: 1\nauthoring:\n', /authoring/],
    ['version: 1\nauthoring: ""\n', /authoring/],
    ['version: 1\nauthoring: blocks-v9\n', /blocks-v9/],
    ['version: 1\nauthoring: [blocks-v3]\n', /authoring/],
    ['version: 1\ntheme: dark\n', /unknown key "theme"/],
    ['version: 1\npageImage: largest\n', /pageImage: unknown value "largest"; allowed: first/],
    ['version: 1\npageImage:\n', /pageImage: unknown value null/],
    ['version: 1\npageImage: [first]\n', /pageImage: unknown value/],
    ['- a\n', /mapping/],
    ['', /mapping/],
    ['version: 1\nversion: 1\n', /./],
  ]);
  assert.ok(parseSiteConfig(new Uint8Array([0xff, 0xfe])).problems, 'not UTF-8');
  assert.ok(parse(`version: 1\n# ${'x'.repeat(70 * 1024)}\n`).problems, 'too large');
});

const BLOCKS = 'version: 1\nblocks:\n  entry: scripts/blocks.js\n  contract: 2\n  eventPrefix: demo\n';

test('blocks: bad shapes are reported with the rule', () => {
  assertRefused([
    ['version: 1\nblocks: scripts/blocks.js\n', /blocks: must be a mapping/],
    ['version: 1\nblocks:\n  entry: lib/blocks.js\n  contract: 2\n  eventPrefix: demo\n', /"blocks" must be/],
    ['version: 1\nblocks:\n  entry: scripts/blocks.js\n  contract: "2"\n  eventPrefix: demo\n', /"blocks" must be/],
    [`${BLOCKS}  extra: 1\n`, /"blocks" must be/],
    // A key that is not a scalar is not a key of the rule.
    [`${BLOCKS}  ? [a]\n  : 1\n`, /"blocks" must be/],
  ]);
});

const SETTINGS =
  'version: 1\ndelivery:\n  assetPrefix: /news/_fw\n  csp: strict\nlinks:\n  external: [/about, /shop/**]\n';

test('delivery and links: values and problems', () => {
  const { config } = parse(SETTINGS);
  assert.deepEqual(config.delivery, { assetPrefix: '/news/_fw', csp: 'strict' });
  assert.deepEqual(config.externalLinks, ['/about', '/shop/**']);
  assert.deepEqual(parse('version: 1\ndelivery:\n  csp: off\n').config.delivery, { assetPrefix: null, csp: 'off' });
  assert.deepEqual(parse('version: 1\nlinks: {}\n').config.externalLinks, []);
  assertRefused([
    ['version: 1\ndelivery:\n  assetPrefix: /news\n', /delivery\.assetPrefix: must be a path of lower-case segments/],
    ['version: 1\ndelivery:\n  csp: on\n', /delivery\.csp: unknown policy "on"; allowed: off, strict/],
    ['version: 1\ndelivery:\n  csp: true\n', /delivery\.csp: unknown policy true/],
    ['version: 1\ndelivery:\n  cdn: x\n', /delivery: unknown key "cdn"; allowed: assetPrefix, csp/],
    ['version: 1\ndelivery: /news/_fw\n', /delivery: must be a mapping, found a string/],
    ['version: 1\nlinks:\n  external: /about\n', /links\.external: must be a list of path globs/],
    ['version: 1\nlinks:\n  external: [about]\n', /links\.external: glob "about" must start with \//],
    ['version: 1\nlinks:\n  external: [/A]\n', /links\.external: glob "\/A" may only use/],
    ['version: 1\nlinks:\n  external: [7]\n', /links\.external: glob 7 must be a string, found a number/],
    ['version: 1\nlinks:\n  internal: []\n', /links: unknown key "internal"/],
    ['version: 1\nlinks: [/about]\n', /links: must be a mapping/],
  ]);
  const globs = Array.from({ length: 201 }, (_, i) => `/p${i}`).join(', ');
  assert.match(problemsOf(`version: 1\nlinks:\n  external: [${globs}]\n`), /lists 201 globs; at most 200/);
});

test('delivery.assetPrefix: page-like segments ending in one `_` segment, never under a reserved prefix', () => {
  const prefix = (value) => `version: 1\ndelivery:\n  assetPrefix: ${value}\n`;
  for (const good of ['/_fw', '/news/_fw', '/news/world/_assets-1']) {
    assert.equal(problemsOf(prefix(good)), '', good);
  }
  for (const bad of ['/news', '/news/_fw/', 'news/_fw', '/_fw/news', '/News/_fw', '/code/_fw', '/media/_x', '42']) {
    assert.match(problemsOf(prefix(bad)), /delivery\.assetPrefix/, bad);
  }
  assert.match(problemsOf(prefix('/editor/_fw')), /reserved prefix/, 'the engine reserves /editor');
  assert.match(problemsOf(prefix(`/${'a'.repeat(100)}/_fw`)), /longer than 100 characters/);
});

test('head.fields: page field names, in order; anything else refuses the file', () => {
  assert.deepEqual(parse('version: 1\nhead:\n  fields: [topic_title, number]\n').config.headFields, [
    'topic_title',
    'number',
  ]);
  assert.deepEqual(parse('version: 1\nhead: {}\n').config.headFields, []);
  assert.deepEqual(parse('version: 1\n').config.headFields, [], 'no key: none');
  const tooMany = Array.from({ length: 33 }, (_, i) => `f${i}`).join(', ');
  assertRefused([
    ['version: 1\nhead: [a]\n', /head: must be a mapping/],
    ['version: 1\nhead:\n  fields: topic\n', /head\.fields: must be a list/],
    ['version: 1\nhead:\n  meta: [a]\n', /head: unknown key "meta"/],
    ['version: 1\nhead:\n  fields: [Topic]\n', /"Topic" is not a page field name/],
    ['version: 1\nhead:\n  fields: [sub-topic]\n', /"sub-topic" is not a page field name/],
    [`version: 1\nhead:\n  fields: [${'a'.repeat(33)}]\n`, /is not a page field name/],
    ['version: 1\nhead:\n  fields: [7]\n', /7 must be a page field name/],
    ['version: 1\nhead:\n  fields: [title]\n', /"title" is a front matter key/],
    ['version: 1\nhead:\n  fields: [template]\n', /"template" is a front matter key/],
    ['version: 1\nhead:\n  fields: [number, number]\n', /"number" is listed twice/],
    [`version: 1\nhead:\n  fields: [${tooMany}]\n`, /lists 33 names; at most 32/],
  ]);
});

const HEAD_YAML = `version: 1
head:
  fields: [number]
  icon: styles/icons/favicon.svg
  appleTouchIcon: styles/icons/touch.png
  themeColor: { light: "#fff", dark: "#0d1117" }
  siteName: Example & Co
  image: styles/social.jpg
`;

test('head settings: icon, appleTouchIcon, themeColor, siteName and image, as written', () => {
  const { config } = parse(HEAD_YAML);
  assert.deepEqual(config.headFields, ['number']);
  assert.deepEqual(config.head, {
    icon: 'styles/icons/favicon.svg',
    appleTouchIcon: 'styles/icons/touch.png',
    themeColor: { light: '#fff', dark: '#0d1117' },
    siteName: 'Example & Co',
    image: 'styles/social.jpg',
  });
  assert.deepEqual(parse('version: 1\nhead:\n  themeColor: "#1f6feb"\n').config.head, { themeColor: '#1f6feb' });
  assert.equal(parse('version: 1\nhead:\n  fields: [number]\n').config.head, null, 'fields alone: no settings');
});

test('head settings: the engine rules, each problem at its field', () => {
  const head = (text) => `version: 1\nhead:\n${text}`;
  assertRefused([
    [head('  icon: /styles/favicon.svg\n'), /head\.icon: "\/styles\/favicon\.svg" must be a file of the site code/],
    [head('  icon: content/favicon.svg\n'), /under components\/, scripts\/, styles\/, templates\//],
    [head('  icon: styles/../site.yaml\n'), /head\.icon/],
    [head('  icon: styles/favicon.ico\n'), /head\.icon: "styles\/favicon\.ico" must be a \.svg, \.png file/],
    [head('  appleTouchIcon: styles/touch.svg\n'), /head\.appleTouchIcon: .* must be a \.png file/],
    [head('  image: styles/social.webp\n'), /head\.image: .* must be a \.png, \.jpg, \.jpeg file/],
    [head('  themeColor: blue\n'), /head\.themeColor: "blue" must be a hex colour/],
    [head('  themeColor: { dusk: "#000" }\n'), /head\.themeColor: unknown key "dusk"; allowed: light, dark/],
    [head('  themeColor: { light: red }\n'), /head\.themeColor\.light: "red" must be a hex colour/],
    [head('  themeColor: [a]\n'), /head\.themeColor: must be a hex colour or a mapping/],
    [head('  siteName: 42\n'), /head\.siteName: 42 must be one line of text/],
    [head(`  siteName: ${'x'.repeat(101)}\n`), /head\.siteName: .* at most 100/],
    [head('  favicon: styles/f.svg\n'), /head: unknown key "favicon"/],
  ]);
  const [problem] = parse(head('  themeColor: { light: red }\n')).problems;
  assert.deepEqual([problem.field, problem.line, problem.column], ['head.themeColor.light', 3, 24]);
});

test('chrome: page paths of header and footer; anything else refuses the file', () => {
  const both = parse('version: 1\nchrome:\n  header: /nav\n  footer: /footer\n').config.chrome;
  assert.deepEqual(both, { header: '/nav', footer: '/footer' });
  assert.deepEqual(parse('version: 1\nchrome:\n  footer: /site/footer\n').config.chrome, { footer: '/site/footer' });
  assert.equal(parse('version: 1\n').config.chrome, null, 'no key: no chrome');
  assertRefused([
    ['version: 1\nchrome: /nav\n', /chrome: must be a mapping of header and footer pages/],
    ['version: 1\nchrome: {}\n', /chrome: names no page/],
    ['version: 1\nchrome:\n  nav: /nav\n', /chrome: unknown key "nav"; allowed: header, footer/],
    ['version: 1\nchrome:\n  header: nav\n', /chrome\.header: "nav" is not a page path/],
    ['version: 1\nchrome:\n  header: /\n', /chrome\.header: "\/" cannot be the root page/],
    ['version: 1\nchrome:\n  header: /Nav\n', /chrome\.header: "\/Nav" is not a page path/],
    ['version: 1\nchrome:\n  footer: https://example.com/f\n', /chrome\.footer: .* is not a page path/],
    ['version: 1\nchrome:\n  footer: [/a]\n', /chrome\.footer: null must be a page path/],
    [`version: 1\nchrome:\n  footer: /${'a'.repeat(200)}\n`, /chrome\.footer: .* is not a page path/],
  ]);
});

const redirects = (tables) => `version: 1\nredirects:\n  from:\n${tables}`;

test('redirects: CSV files and tabs of a Sheet, with the source `content` by default', () => {
  const { config } = parse(redirects('    - path: moves.csv\n    - { source: articles, path: Moves, tab: Old }\n'));
  assert.deepEqual(config.redirects, [
    { source: 'content', path: 'moves.csv', tab: null },
    { source: 'articles', path: 'Moves', tab: 'Old' },
  ]);
  const decomposed = parse(redirects('    - path: "cafe\\u0301/moves.csv"\n')).config.redirects;
  assert.equal(decomposed[0].path, 'caf\u00e9/moves.csv', 'a path in NFC');
  const most = Array.from({ length: 32 }, (_, i) => `    - path: moves-${i}.csv\n`).join('');
  assert.equal(parse(redirects(most)).config.redirects.length, 32);
  assert.equal(Object.hasOwn(parse('version: 1\n').config, 'redirects'), false, 'no key: none');
});

test('redirects: the engine rules, each problem at its table', () => {
  const list = /redirects: needs a from list with 1 to 32 tables/;
  const table = /redirects\.from: needs a relative CSV or Sheet path, optional source and a tab only for a Sheet/;
  const tooMany = Array.from({ length: 33 }, (_, i) => `    - path: moves-${i}.csv\n`).join('');
  assertRefused([
    ['version: 1\nredirects:\n', list],
    ['version: 1\nredirects: moves.csv\n', list],
    ['version: 1\nredirects: [moves.csv]\n', list],
    ['version: 1\nredirects: {}\n', list],
    ['version: 1\nredirects:\n  from: moves.csv\n', list],
    ['version: 1\nredirects:\n  from: []\n', list],
    ['version: 1\nredirects:\n  to: [{ path: moves.csv }]\n', list],
    ['version: 1\nredirects:\n  from: [{ path: moves.csv }]\n  status: 301\n', list],
    [redirects(tooMany), list],
    ...[
      'moves.csv',
      '{}',
      '{ path: ../x }',
      '{ path: ./x.csv }',
      '{ path: a//x.csv }',
      '{ path: /root }',
      '{ path: "a\\\\x.csv" }',
      '{ path: "x.csv?a" }',
      '{ path: "x.csv#a" }',
      '{ path: x.json }',
      '{ path: x.JSONL }',
      '{ path: 7 }',
      '{ path: x.csv, tab: A }',
      '{ path: Moves, tab: "" }',
      '{ path: Moves, sheet: Old }',
      '{ path: x.csv, source: Articles }',
      `{ path: ${'a'.repeat(513)} }`,
      `{ path: Moves, tab: ${'a'.repeat(101)} }`,
      `{ path: x.csv, source: ${'a'.repeat(41)} }`,
    ].map((item) => [redirects(`    - ${item}\n`), table]),
    [redirects('    - path: moves.csv\n    - path: moves.csv\n'), /redirects\.from: lists the same table twice/],
    [redirects('    - path: moves.csv\n    - { path: moves.csv, source: content }\n'), /lists the same table twice/],
  ]);
  const [problem] = parse(redirects('    - path: moves.csv\n    - path: x.json\n')).problems;
  assert.deepEqual([problem.field, problem.line, problem.column], ['redirects.from', 5, 7]);
});

test('sitemap: `true` is /sitemap.xml, a mapping names another target; no key: none', () => {
  assert.deepEqual(parse('version: 1\nsitemap: true\n').config.sitemap, { target: '/sitemap.xml' });
  const section = parse('version: 1\nsitemap:\n  target: /news/sitemap.xml\n').config.sitemap;
  assert.deepEqual(section, { target: '/news/sitemap.xml' });
  assert.deepEqual(parse('version: 1\nsitemap: { target: /a/b_c/site.map-1.xml }\n').config.sitemap, {
    target: '/a/b_c/site.map-1.xml',
  });
  assert.equal(Object.hasOwn(parse('version: 1\n').config, 'sitemap'), false, 'no key: none');
  const longest = `/${'a'.repeat(189)}.xml`;
  assert.equal(longest.length, 194);
  assert.equal(parse(`version: 1\nsitemap: { target: ${longest} }\n`).config.sitemap.target, longest);
});

test('sitemap: the engine rules of the value and of the target', () => {
  const form = /sitemap: must be `true` or a mapping with `target`, found /;
  const target = (value) => `version: 1\nsitemap:\n  target: ${value}\n`;
  const normalised =
    'must be a normalised path: lower-case segments of a-z, 0-9, -, _ and . that do not start with a dot ' +
    '(no empty, . or .. segments)';
  assertRefused([
    ['version: 1\nsitemap: false\n', form],
    ['version: 1\nsitemap:\n', form],
    ['version: 1\nsitemap: /sitemap.xml\n', form],
    ['version: 1\nsitemap: "true"\n', form],
    ['version: 1\nsitemap: [/sitemap.xml]\n', form],
    ['version: 1\nsitemap: {}\n', /sitemap: names no `target`; write `sitemap: true`/],
    ['version: 1\nsitemap: { source: default }\n', /sitemap: unknown key "source"; allowed: target/],
    ['version: 1\nsitemap: { origin: "https://x.org" }\n', /sitemap: unknown key "origin"; allowed: target/],
    [target('[1]'), /sitemap\.target: null must be a path ending in \.xml/],
    [target('7'), /sitemap\.target: 7 must be a path ending in \.xml/],
    [target('/news/sitemap.json'), /sitemap\.target: "\/news\/sitemap\.json" must end in \.xml/],
    [target('news/sitemap.xml'), /sitemap\.target: "news\/sitemap\.xml" must be an absolute path \(start with \/\)/],
    [target('/code/sitemap.xml'), /sitemap\.target: .* is under the reserved prefix \/code\//],
    [target('/media/sitemap.xml'), /sitemap\.target: .* is under the reserved prefix \/media\//],
    [target('/News/Sitemap.xml'), /sitemap\.target: .* must be a normalised path/],
    [target('/news/_fw/code/sitemap.xml'), /is where code and media files are served under an asset prefix/],
    [target('/_fw/media/sitemap.xml'), /is where code and media files are served under an asset prefix/],
  ]);
  for (const path of ['/news//sitemap.xml', '/news/../sitemap.xml', '/news/.xml']) {
    assert.ok(problemsOf(target(path)).endsWith(`sitemap.target: ${JSON.stringify(path)} ${normalised}`), path);
  }
  const [problem] = parse(target('/news/sitemap.json')).problems;
  assert.deepEqual([problem.field, problem.line, problem.column], ['sitemap.target', 3, 11]);
});

test('sitemap.target: every part beside it is an address too, so the longest part bounds the target', () => {
  const tooLong = `/${'a'.repeat(190)}.xml`;
  const lastPart = `/${'a'.repeat(190)}-50000.xml`;
  const part = `its part "${lastPart}" is longer than 200 characters`;
  const expected = `3:11 sitemap.target: "${tooLong}" is too long: ${part}`;
  assert.equal(problemsOf(`version: 1\nsitemap:\n  target: ${tooLong}\n`), expected);
  const over = `/${'a'.repeat(197)}.xml`;
  assert.match(
    problemsOf(`version: 1\nsitemap:\n  target: ${over}\n`),
    /sitemap\.target: .* is longer than 200 characters$/,
  );
  assert.match(
    problemsOf('version: 1\nsitemap: true\nsitmap: true\n'),
    /unknown key "sitmap"; allowed: .*redirects, sitemap, languages$/,
  );
});

test('every key at once, and problems at the line and column of the value', () => {
  const pages = 'authoring: blocks-v3\nhead:\n  fields: [number]\nchrome:\n  header: /nav\n';
  const tables = 'redirects:\n  from: [{ path: moves.csv }]\n';
  const all = `${SETTINGS}${pages}${tables}sitemap: true\n`;
  assert.equal(problemsOf(all), '');
  const [problem] = parse('version: 1\nchrome:\n  header: nav\n').problems;
  assert.deepEqual({ line: problem.line, column: problem.column, field: problem.field }, {
    line: 3,
    column: 11,
    field: 'chrome.header',
  });
});

// The site.yaml of the foliwake.org site (foliwake/foliwake-site), as committed with its site chrome.
const FOLIWAKE_ORG_SITE_YAML = `version: 1
# No \`authoring\` default: each page names its dialect in its front matter (\`authoring: blocks-v3\`).
# A default here would apply to the pages of every content source of the site, and a site with a
# Drupal or Google Docs source refuses it: their pages cannot be written in blocks-v3.
chrome:
  header: /nav
  footer: /footer
`;

test('the foliwake.org site.yaml (version 1 and chrome) passes', () => {
  const { config, problems } = parse(FOLIWAKE_ORG_SITE_YAML);
  assert.equal(problems, undefined);
  assert.deepEqual(config, { ...DEFAULT_SITE_CONFIG, chrome: { header: '/nav', footer: '/footer' } });
});

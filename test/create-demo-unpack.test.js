// create-foliwake --template <demo> with an archive that is hostile, damaged or not there: the run is refused with the
// reason, and nothing is written, neither in the new folder nor beside it. Each archive is a good demo with one fault.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { CreateUsageError, PACKAGE, json, plainIO, projectFiles, runCreate, workspaces } from './helpers/create.js';
import { demoArchive, serve, tarOf } from './helpers/showroom.js';

const { demoConfigProblem } = await import(path.join(PACKAGE, 'dist/demo-config.js'));
const { fetchShowroom } = await import(path.join(PACKAGE, 'dist/showroom.js'));

const TIMEOUT = { timeout: 60_000 };
const MIB = 1024 * 1024;
const ws = workspaces(after);
const starter = await projectFiles({ template: 'minimal', target: '/x/evil', siteId: 'evil' });

/** The files of a good demo, some of them replaced. */
function demoWith(changes = {}) {
  const files = new Map(starter.map((file) => [file.path, file.bytes]));
  for (const [file, text] of Object.entries({ 'template.json': '{}', ...changes })) files.set(file, Buffer.from(text));
  return [...files].map(([file, bytes]) => ({ path: file, bytes }));
}

const inDemo = (file, rest = {}) => ({ path: `showroom/demos/evil/${file}`, body: 'x', ...rest });

/** Runs create against a server with this answer; resolves to the refusal. Nothing may be left in the workspace. */
async function refusalOf(answer) {
  const w = await ws();
  const server = await serve(answer);
  try {
    const before = await readdir(w.dir, { recursive: true });
    const io = plainIO(w.cwd, { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address }).io;
    const error = await runCreate({ folder: 'site', template: 'evil' }, io).then(
      (status) => assert.fail(`not refused: ${status}`),
      (reason) => reason,
    );
    assert.ok(error instanceof CreateUsageError, error.stack);
    assert.match(error.message, /Nothing was written/);
    assert.deepEqual(await readdir(w.dir, { recursive: true }), before);
    return error.message;
  } finally {
    await server.close();
  }
}

test('the demo that the faults are put into is good', TIMEOUT, async () => {
  const w = await ws();
  const server = await serve(demoArchive(demoWith()));
  try {
    const run = plainIO(w.cwd, { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address });
    assert.equal(await runCreate({ folder: 'site', template: 'evil' }, run.io), 0, run.err());
  } finally {
    await server.close();
  }
});

test('the engine\'s setting `collections`: absent or {}', () => {
  const config = JSON.parse(starter.find((file) => file.path === 'foliwake.config.json').bytes);
  const pages = ['content/index.md'];
  assert.equal(demoConfigProblem(config, pages), undefined);
  config.sites[0].collections = {};
  assert.equal(demoConfigProblem(config, pages), undefined);
});

test('a name that leaves the folder, or is Git metadata, or is no plain name', TIMEOUT, async () => {
  const names = [
    '../../../../escaped.txt',
    'content/../../escaped.txt',
    './escaped.txt',
    '/absolute.txt',
    'content//twice.txt',
    '..\\escaped.txt',
    'C:\\escaped.txt',
    '.git/hooks/post-commit',
    'content/.GIT/config',
    'git~1/config',
    '.git./config',
    'line\nbreak',
    '\u001b[2J',
  ];
  for (const name of names) {
    const said = await refusalOf(demoArchive(demoWith(), [inDemo(name)]));
    assert.ok(said.includes(`a file with an unsafe name, ${JSON.stringify(name)}`), `${name}: ${said}`);
  }
});

test('a symbolic or a hard link, also one that a later file would be written through', TIMEOUT, async () => {
  for (const type of ['1', '2']) {
    const link = inDemo('content/out', { type, linkTo: '/tmp', body: '' });
    const said = await refusalOf(demoArchive(demoWith(), [link, inDemo('content/out/file.txt')]));
    assert.match(said, /content\/out is a link, and only plain files are taken/);
  }
});

test('a device, or any other kind of entry', TIMEOUT, async () => {
  const said = await refusalOf(demoArchive(demoWith(), [inDemo('device', { type: '3', body: '' })]));
  assert.match(said, /an entry has the unsupported type "3"/);
});

test('an entry whose pax header gives another size than its own header', TIMEOUT, async () => {
  const pax = { path: 'pax', type: 'x', body: '11 size=99\n' };
  assert.match(await refusalOf(demoArchive(demoWith(), [pax, inDemo('a.txt')])), /gives its size in a form/);
});

test('the same path twice, also in another letter case, or a file where a folder is needed', TIMEOUT, async () => {
  const clashes = [
    ['site.yaml', 'site.yaml'],
    ['SITE.yaml', 'SITE.yaml'],
    ['content', 'content'],
    ['content/index.md/more.txt', 'content/index.md'],
  ];
  for (const [file, named] of clashes) {
    const said = await refusalOf(demoArchive(demoWith(), [inDemo(file)]));
    assert.ok(said.includes(`more than one file needs the path ${named}`), `${file}: ${said}`);
  }
});

test('a second template.json cannot hide what the first one or the second one leaves out', TIMEOUT, async () => {
  const leaveOut = '{ "leaveOut": ["content/audio"] }';
  for (const [first, second] of [['{}', leaveOut], [leaveOut, '{}']]) {
    const files = demoWith({ 'template.json': first, 'content/audio/one.mp3': 'a recording' });
    const said = await refusalOf(demoArchive(files, [inDemo('template.json', { body: second })]));
    assert.match(said, /more than one file needs the path template\.json/);
  }
});

test('a clash is found before --overwrite moves anything', TIMEOUT, async () => {
  const w = await ws();
  const server = await serve(demoArchive(demoWith(), [inDemo('site.yaml')]));
  try {
    const target = path.join(w.cwd, 'site');
    await mkdir(target);
    await writeFile(path.join(target, 'mine.txt'), 'mine');
    const before = await stat(target);
    const io = plainIO(w.cwd, { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address }).io;
    const request = { folder: 'site', template: 'evil', existing: 'clear' };
    await assert.rejects(runCreate(request, io), /more than one file needs the path site\.yaml/);
    assert.equal((await stat(target)).mtimeMs, before.mtimeMs, 'the folder was not touched');
  } finally {
    await server.close();
  }
});

test('an archive with two folders at its top', TIMEOUT, async () => {
  const other = { path: 'other/demos/evil/template.json', body: '{ "leaveOut": ["content"] }' };
  assert.match(await refusalOf(demoArchive(demoWith(), [other])), /does not have exactly one folder at its top/);
});

test('too many files, files too large, an archive that unpacks to too much', TIMEOUT, async () => {
  const many = Array.from({ length: 1001 }, (_, at) => inDemo(`content/${at}.txt`));
  assert.match(await refusalOf(demoArchive(demoWith(), many)), /more than 1000 files/);
  const large = inDemo('content/large.bin', { body: Buffer.alloc(50 * MIB) });
  assert.match(await refusalOf(demoArchive(demoWith(), [large])), /larger than 50 MiB/);
  const bomb = gzipSync(Buffer.alloc(200 * MIB + 1), { level: 1 });
  assert.match(await refusalOf(bomb), /unpacks to more than 200 MiB/);
});

test('a download without end is stopped at its limit', TIMEOUT, async () => {
  const chunk = randomBytes(MIB);
  let sent = 0;
  const endless = (request, response) => {
    const send = () => {
      sent += 1;
      if (!response.destroyed) response.write(chunk, send);
    };
    send();
  };
  assert.match(await refusalOf(endless), /it is larger than 50 MiB/);
  assert.ok(sent < 100, `${sent} MiB were sent`);
});

test('an archive that is damaged, cut off or something else', TIMEOUT, async () => {
  const good = demoArchive(demoWith());
  assert.match(await refusalOf(good.subarray(0, good.length - 20)), /it is no complete tar\.gz/);
  assert.match(await refusalOf(Buffer.from('<html>not found</html>')), /it is no complete tar\.gz/);
  const tar = tarOf([inDemo('template.json', { body: '{}' })]);
  assert.match(await refusalOf(gzipSync(tar.subarray(0, 1024))), /it ends too early/);
  tar[0] ^= 1;
  assert.match(await refusalOf(gzipSync(tar)), /a header is damaged/);
});

test('no answer, a refusal, or a server that stops answering', TIMEOUT, async () => {
  const said = await refusalOf((request, response) => response.writeHead(404).end());
  assert.match(said, /^"evil" is not a built-in template \(minimal, examples\), and the demos could not be read from /);
  assert.match(said, /the answer was 404\. Nothing was written\. The built-in templates need no network\.$/);
  assert.match(await refusalOf((request, response) => response.destroy()), /could not be read from .*: \S/);

  const silent = await serve((request, response) => response.write('x'));
  try {
    await assert.rejects(fetchShowroom('evil', silent.address, 200), /no complete answer within 0\.2 seconds/);
  } finally {
    await silent.close();
  }
});

test('a template.json that this version does not understand, or that does not fit the demo', TIMEOUT, async () => {
  const faults = [
    ['{ "leaveout": ["content"] }', /the unknown key "leaveout"/],
    ['{ "leaveOut": "content" }', /"leaveOut" in its template\.json is no list of paths/],
    ['{ "leaveOut": ["../other"] }', /"leaveOut" in its template\.json is no list of paths/],
    ['{ "leaveOut": ["content/audio"] }', /it wants to leave out content\/audio, which it does not have/],
    ['{ "note": "a\\u001b[2Jb" }', /"note" in its template\.json is no line/],
    ['{ "note": "a\\u2028b" }', /"note" in its template\.json is no line/],
    ['{ "note": "a\\u202eb" }', /"note" in its template\.json is no line/],
    ['[]', /its template\.json is no JSON object/],
    ['{', /its template\.json is no JSON object/],
  ];
  for (const [text, reason] of faults) {
    assert.match(await refusalOf(demoArchive(demoWith({ 'template.json': text }))), reason, text);
  }
});

test('a text that still links a left-out file', TIMEOUT, async () => {
  const files = demoWith({
    'template.json': '{ "leaveOut": ["content/audio"] }',
    'content/audio/one.mp3': 'a recording',
    'content/more/index.md': 'Listen to [the first chapter](../audio/one.mp3) now.\n',
  });
  const said = await refusalOf(demoArchive(files));
  assert.match(said, /content\/more\/index\.md links content\/audio\/one\.mp3, which is left out/);
});

/** Most of them lead to content/ when they are normalized first; the engine gets them as they are written. */
const BAD_ROOTS = [
  '../up', './tests', '', '.', './', '/content', 'content/', './content/', '././content', 'content/.', './/content',
  'x/../content', 'a\0/../content', `${'./'.repeat(2048)}content`, '.\\content', 'con%74ent', ' content', 7,
];

/** Rules that the engine refuses, or that are more than a demo needs. */
const RULE = { match: '{page}.md', path: '/{page}' };
const mappingFaults = [
  [{}, /mappings\[0\]: "match" must be/],
  [{ ...RULE, typo: true }, /unknown key "sources\[0\]\.mappings\[0\]\.typo"/],
  [{ ...RULE, match: '*' }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: '/{page}.md' }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: '{a}{b}.md' }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: '{Page}.md' }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: '{page}/{page}.md' }, /mappings\[0\]: "match" names \{page\} twice/],
  [{ ...RULE, match: `${'a'.repeat(298)}.md` }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: '../{page}.md' }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: 'a//{page}.md' }, /mappings\[0\]: "match" must be/],
  [{ ...RULE, match: '{page}.md/x' }, /mappings\[0\]: "match" must be/],
  [{ match: 'index.md' }, /mappings\[0\]: "path" must be/],
  [{ ...RULE, path: 'page' }, /mappings\[0\]: "path" must be/],
  [{ ...RULE, path: '/Page' }, /mappings\[0\]: "path" must be/],
  [{ ...RULE, path: '/{page}/' }, /mappings\[0\]: "path" must be/],
  [{ ...RULE, path: '/media/{page}' }, /mappings\[0\]: "path" must be/],
  [{ ...RULE, path: '/{other}' }, /mappings\[0\]: "path" uses \{other\}, which "match" does not name/],
  [[RULE, { ...RULE, path: '/' }], /mappings\[1\]: "match" is the same as in an earlier rule/],
];

test('a local configuration that could not show the demo', TIMEOUT, async () => {
  const configOf = (change) => {
    const config = JSON.parse(starter.find((file) => file.path === 'foliwake.config.json').bytes);
    change(config, config.sites[0], config.sites[0].sources[0]);
    return JSON.stringify(config);
  };
  const faults = [
    [(config) => (config.sites = []), /"sites" must list exactly one site/],
    [(config, site) => config.sites.push(site), /"sites" must list exactly one site/],
    [(config) => (config.sites = [true]), /sites\[0\] must be an object/],
    [(config) => (config.sites = ['site']), /sites\[0\] must be an object/],
    [(config) => (config.version = 2), /"version" must be 1/],
    [(config) => (config.listeners = {}), /unknown key "listeners"/],
    [(config, site) => (site.storage = {}), /unknown key "sites\[0\]\.storage"/],
    [(config, site) => delete site.code, /"code" must be \{ "root": "\." \}/],
    [(config, site) => (site.code = { root: '/etc' }), /"code" must be \{ "root": "\." \}/],
    [(config, site) => (site.files = true), /"files" must be an object/],
    [(config, site) => (site.files = { allow: 'indexed' }), /"files\.allow" must be a list of/],
    [(config, site) => (site.files = { allow: ['exe'] }), /"files\.allow" must be a list of/],
    [(config, site) => (site.files = { typo: 1 }), /unknown key "files\.typo"/],
    ...[true, null, [], 'on', { tables: true }].map((value) => [
      (config, site) => (site.collections = value),
      /"collections" must be \{\} \(it turns the reading of collection tables on\)/,
    ]),
    [(config, site) => delete site.sources, /"sources" must list exactly one source/],
    [(config, site) => (site.sources = []), /"sources" must list exactly one source/],
    [(config, site, source) => site.sources.push(source), /"sources" must list exactly one source/],
    [(config, site) => (site.sources = [null]), /sources\[0\] must be an object/],
    [(config, site, source) => delete source.id, /sources\[0\]: "id" must be/],
    [(config, site, source) => (source.id = 'BAD ID'), /sources\[0\]: "id" must be/],
    [(config, site, source) => (source.id = 'a'.repeat(41)), /sources\[0\]: "id" must be/],
    [(config, site, source) => (source.typo = true), /unknown key "sources\[0\]\.typo"/],
    [(config, site, source) => (source.settings.typo = true), /unknown key "sources\[0\]\.settings\.typo"/],
    [(config, site, source) => (source.plugin = 'google-docs'), /sources\[0\]: "plugin" must be "local-markdown"/],
    [(config, site, source) => (source.owns = ['x']), /sources\[0\]: "owns" must be \["\/"\]/],
    [(config, site, source) => (source.mappings = []), /sources\[0\]: "mappings" must be a list of 1 to 50/],
    ...mappingFaults.map(([rule, reason]) => [(config, site, source) => (source.mappings = [].concat(rule)), reason]),
    [(config, site, source) => (source.settings = undefined), /sources\[0\]: "settings\.root" must be a folder/],
    ...BAD_ROOTS.map((root) => [
      (config, site, source) => (source.settings.root = root),
      /sources\[0\]: "settings\.root" must be a folder/,
    ]),
  ];
  for (const [change, reason] of faults) {
    const text = configOf(change);
    assert.match(await refusalOf(demoArchive(demoWith({ 'foliwake.config.json': text }))), reason, text);
  }
});

const configWith = (root) => {
  const source = { id: 'a', plugin: 'local-markdown', owns: ['/'], settings: { root } };
  return { version: 1, sites: [{ id: 'x', code: { root: '.' }, sources: [source] }] };
};

test('the folder of pages has a short plain name, also when the demo has such a folder', () => {
  const problemOf = (root) => demoConfigProblem(configWith(root), [`${root}/index.md`]);
  for (const root of ['content', 'my-site/pages_2.0']) assert.equal(problemOf(root), undefined, root);
  for (const root of ['.hidden', 'a/.b', 'a b', 'a'.repeat(201)]) {
    assert.match(problemOf(root) ?? 'nothing', /"settings\.root" must be a folder/, root);
  }
});

test('a long rule with a fault at its end is refused at once', { timeout: 30_000 }, () => {
  // In a process of its own: an expression that backtracks without end could not be stopped here.
  const rules = [
    { match: `${'a/'.repeat(147)}x.txt`, path: '/' },
    { match: `${'{a}/'.repeat(70)}x.txt`, path: '/' },
    { match: 'x.md', path: `${'/a-a'.repeat(49)}!` },
    { match: 'x.md', path: `/${'a-'.repeat(99)}` },
  ];
  const script = `
    const { demoConfigProblem } = await import(process.argv[1]);
    for (const rule of ${JSON.stringify(rules)}) {
      const config = ${JSON.stringify(configWith('content'))};
      config.sites[0].sources[0].mappings = [rule];
      console.log(demoConfigProblem(config, ['content/x.md']));
    }`;
  const module = path.join(PACKAGE, 'dist/demo-config.js');
  const args = ['--input-type=module', '-e', script, module];
  const said = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10_000 });
  assert.equal(said.status, 0, said.stderr || 'it took more than 10 seconds');
  assert.equal(said.stdout.match(/mappings\[0\]: "(match|path)" must be/g).length, rules.length);
});

test('more entries, or a larger JSON file, than a showroom has', TIMEOUT, async () => {
  const others = Array.from({ length: 20_001 }, (_, at) => ({ path: `showroom/other/${at}`, body: '' }));
  assert.match(await refusalOf(demoArchive(demoWith(), others)), /more than 20000 entries/);
  const padded = `{${' '.repeat(MIB)}}`;
  const large = demoArchive(demoWith({ 'template.json': padded }));
  assert.match(await refusalOf(large), /template\.json is larger than 1 MiB/);
  const pax = { path: 'pax', type: 'x', body: 'x'.repeat(65 * 1024) };
  assert.match(await refusalOf(demoArchive(demoWith(), [pax])), /a pax header is too large/);
});

test('a configuration with every part that a demo may use', TIMEOUT, async () => {
  const w = await ws();
  const config = JSON.parse(starter.find((file) => file.path === 'foliwake.config.json').bytes);
  const start = { match: 'index.md', path: '/' };
  const notes = { match: 'notes/{year}/a-{page}.md', path: '/notes/{year}/{page}' };
  config.sites[0].files = { allow: ['indexed', 'text'] };
  config.sites[0].sources[0].mappings = [start, notes, RULE];
  const server = await serve(demoArchive(demoWith({ 'foliwake.config.json': JSON.stringify(config) })));
  try {
    const run = plainIO(w.cwd, { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address });
    assert.equal(await runCreate({ folder: 'site', template: 'evil' }, run.io), 0, run.err());
    const written = json(path.join(w.cwd, 'site', 'foliwake.config.json'));
    assert.deepEqual(written.sites, [{ ...config.sites[0], id: 'site' }]);
  } finally {
    await server.close();
  }
});

/** A rule that keeps the showroom's own page out of the site, as the engine writes it. */
const IGNORED = { match: 'showroom.md', ignore: true };

/** A demo with content/showroom.md, these rules, this list of what it leaves out, and more files. */
function demoIgnoring(rules, leaveOut = ['content/showroom.md'], more = {}) {
  const config = JSON.parse(starter.find((file) => file.path === 'foliwake.config.json').bytes);
  config.sites[0].sources[0].mappings = rules;
  return demoWith({
    'foliwake.config.json': JSON.stringify(config),
    'template.json': JSON.stringify({ leaveOut }),
    'content/showroom.md': '# Only in the showroom\n',
    ...more,
  });
}

test('an ignore rule for a left-out file is taken, and the copy does not get it', TIMEOUT, async () => {
  const w = await ws();
  const server = await serve(demoArchive(demoIgnoring([IGNORED, RULE])));
  try {
    const run = plainIO(w.cwd, { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address });
    assert.equal(await runCreate({ folder: 'site', template: 'evil' }, run.io), 0, run.err());
    const written = json(path.join(w.cwd, 'site', 'foliwake.config.json'));
    assert.deepEqual(written.sites[0].sources[0].mappings, [RULE]);
    await assert.rejects(stat(path.join(w.cwd, 'site', 'content', 'showroom.md')), { code: 'ENOENT' });
  } finally {
    await server.close();
  }
});

test('an ignore rule for a file that is not left out, or more than such a rule', TIMEOUT, async () => {
  const DRAFT = { 'content/draft.md': '# Draft\n' };
  const mustLeaveOut = (file) => new RegExp(`"${file}" is ignored, so the demo must leave out content/${file}`);
  const faults = [
    [demoIgnoring([IGNORED, RULE], []), mustLeaveOut('showroom\\.md')],
    [demoIgnoring([IGNORED, RULE], ['content/draft.md'], DRAFT), mustLeaveOut('showroom\\.md')],
    [demoIgnoring([{ match: 'other.md', ignore: true }, RULE]), mustLeaveOut('other\\.md')],
    [demoIgnoring([{ ...IGNORED, ignore: false }, RULE]), /mappings\[0\]: "ignore" can only be true/],
    [demoIgnoring([{ ...IGNORED, ignore: 'true' }, RULE]), /mappings\[0\]: "ignore" can only be true/],
    [demoIgnoring([{ match: '{page}.md', ignore: true }, RULE]), /mappings\[0\]: an "ignore" rule must name one/],
    [demoIgnoring([{ match: '../showroom.md', ignore: true }, RULE]), /mappings\[0\]: an "ignore" rule must name/],
    [demoIgnoring([{ ignore: true }, RULE]), /mappings\[0\]: an "ignore" rule must name one Markdown file/],
    [demoIgnoring([{ ...IGNORED, path: '/showroom' }, RULE]), /unknown key "sources\[0\]\.mappings\[0\]\.path"/],
    [demoIgnoring([{ ...IGNORED, note: 'mine' }, RULE]), /unknown key "sources\[0\]\.mappings\[0\]\.note"/],
    [demoIgnoring([IGNORED, IGNORED, RULE]), /mappings\[1\]: "match" is the same as in an earlier rule/],
    [demoIgnoring([IGNORED]), /sources\[0\]: "mappings" must have a rule with "path"/],
  ];
  for (const [files, reason] of faults) assert.match(await refusalOf(demoArchive(files)), reason);
});

test('a lockfile that is no JSON object', TIMEOUT, async () => {
  const said = await refusalOf(demoArchive(demoWith({ 'package-lock.json': '[]' })));
  assert.match(said, /its package-lock\.json is no JSON object/);
});

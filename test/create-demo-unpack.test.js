// create-foliwake --template <demo> with an archive that is hostile, damaged or not there: the run is refused with the
// reason, and nothing is written, neither in the new folder nor beside it. Each archive is a good demo with one fault.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { CreateUsageError, PACKAGE, plainIO, projectFiles, runCreate, workspaces } from './helpers/create.js';
import { demoArchive, serve, tarOf } from './helpers/showroom.js';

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

test('the same file twice', TIMEOUT, async () => {
  const w = await ws();
  const server = await serve(demoArchive(demoWith(), [inDemo('site.yaml', { body: 'version: 1\n' })]));
  try {
    const io = plainIO(w.cwd, { ...w.env, FOLIWAKE_SHOWROOM_ARCHIVE: server.address }).io;
    await assert.rejects(runCreate({ folder: 'site', template: 'evil' }, io), CreateUsageError);
    assert.deepEqual(await readdir(w.cwd), [], 'the half-written project is taken back');
  } finally {
    await server.close();
  }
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

test('a configuration without exactly one site', TIMEOUT, async () => {
  for (const sites of [[], [{ id: 'a' }, { id: 'b' }]]) {
    const files = demoWith({ 'foliwake.config.json': JSON.stringify({ version: 1, sites }) });
    assert.match(await refusalOf(demoArchive(files)), /does not list exactly one site/);
  }
});

import assert from 'node:assert/strict';
import { readFile, writeFile, access } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

let home, fake;
before(async () => {
  home = await cliHome();
  fake = await startFakeCoreServer();
});
after(async () => {
  await fake.close();
  await home.cleanup();
});
const run = (...args) =>
  runCli(['redirects', ...args, '--site', 'docs'], {
    cwd: home.cwd,
    env: { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN },
  });
const file = (name) => path.join(home.cwd, name);
const at = { source: 'content', path: 'moves.csv', tab: null, row: 3 };
const row = { source: '/old', destination: '/new', at, status: 301, exactOnly: false };
const release = 'sr_preview';
const absent = { release, reason: 'absent', source: null, destination: null, status: 404 };
const miss = ({ addresses }) => ({ release, answers: addresses.map(() => absent) });

test('CSV quoting, repeated paths and a new table of missing paths, with no private URL parts sent', async () => {
  await writeFile(
    file('old.csv'),
    '\ufeffRank,Old URL,Note\r\n1,"https://example.org/a/a,b?private#more","x\nx"\r\n2,/a/a?other,c\r\n3,/a/a,b\r\n',
  );
  fake.handlers['redirects.testBatch'] = miss;
  const result = await run('test', '--file', 'old.csv', '--missing', 'rest.csv', '--exit-code');
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stdout, /3 missing.*\n1 repeated path\.\n  \/a\/…  3/);
  assert.equal(await readFile(file('rest.csv'), 'utf8'), 'Source,Destination,Status\r\n"/a/a,b",,\r\n"/a/a",,\r\n');
  const call = fake.rpcCalls('redirects.testBatch').at(-1);
  assert.equal(call.method, 'POST');
  assert.deepEqual(call.input, { site: 'docs', channel: 'preview', addresses: ['/a/a,b', '/a/a', '/a/a'] });
  const json = await run('test', '--file', 'old.csv', '--json');
  assert.deepEqual(json.json, miss(call.input));
});

test('an odd text line is reported by physical line and the remaining paths still get tested', async () => {
  const bad = 'https://old.example//double/slash';
  await writeFile(file('odd.txt'), `Heading\n\n/one\n${bad}?private#secret\n/two\n`);
  fake.handlers['redirects.testBatch'] = miss;
  const result = await run('test', '--file', 'odd.txt', '--missing', 'odd.csv', '--exit-code', '--json');
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stderr, /line 1 .*Heading/);
  assert.match(result.stderr, /line 4 .*https:\/\/old.example\/\/double\/slash/);
  assert.doesNotMatch(result.stderr, /private|secret/);
  const addresses = ['/one', '/two'];
  assert.deepEqual(fake.rpcCalls('redirects.testBatch').at(-1).input.addresses, addresses);
  assert.deepEqual(result.json, miss({ addresses }));
  assert.equal(await readFile(file('odd.csv'), 'utf8'), 'Source,Destination,Status\r\n"/one",,\r\n"/two",,\r\n');
});

test('semicolon CSV counts blank and quoted lines and reports only the invalid address cell', async () => {
  const text = '"Note, name";URL\r\n"a;\r\nb";/one\r\n\r\nprivate;wrong\r\nx;"/a,b"\r\n';
  await writeFile(file('odd-rows.csv'), text);
  fake.handlers['redirects.testBatch'] = miss;
  const result = await run('test', '--file', 'odd-rows.csv');
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /line 5 .*wrong/);
  assert.doesNotMatch(result.stderr, /private/);
  assert.deepEqual(fake.rpcCalls('redirects.testBatch').at(-1).input.addresses, ['/one', '/a,b']);
  await writeFile(file('paths.csv'), '/one;a\n/two;b');
  assert.equal((await run('test', '--file', 'paths.csv')).code, 0);
  assert.deepEqual(fake.rpcCalls('redirects.testBatch').at(-1).input.addresses, ['/one;a', '/two;b']);
});

test('existing --missing or no usable lines stops before any lookup, with bounded warnings', async () => {
  const before = fake.requests.length;
  await writeFile(file('exists.csv'), 'keep');
  await writeFile(file('valid.txt'), '/one');
  const exists = await run('test', '--file', 'valid.txt', '--missing', 'exists.csv');
  assert.equal(exists.code, 1);
  assert.match(exists.stderr, /Choose a new file/);
  assert.equal(await readFile(file('exists.csv'), 'utf8'), 'keep');
  await writeFile(file('none.txt'), 'wrong\n'.repeat(20000));
  const invalid = await run('test', '--file', 'none.txt');
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /20000 invalid/);
  assert.ok(invalid.stderr.split('\n').length < 25);
  assert.equal(fake.requests.length, before);
});

test('both limits include the JSON envelope and escaped UTF-8 bytes, with order preserved', async () => {
  const paths = [...Array(2001).fill('/a'), ...Array(300).fill('/' + 'é"'.repeat(1700))];
  await writeFile(file('old.txt'), paths.join('\n'));
  const calls = [];
  fake.handlers['redirects.testBatch'] = (input) => {
    calls.push(input);
    return miss(input);
  };
  const result = await run('test', '--file', 'old.txt', '--channel', 'live');
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(
    calls.flatMap((c) => c.addresses),
    paths,
  );
  assert.equal(calls[0].addresses.length, 1000);
  assert.ok(calls.length >= 5);
  for (const call of calls) {
    assert.equal(call.channel, 'live');
    assert.ok(call.addresses.length <= 1000);
    assert.ok(Buffer.byteLength(JSON.stringify(call)) <= 1_000_000);
  }
  let n = 0;
  fake.handlers['redirects.testBatch'] = (input) => ({ ...miss(input), release: ++n === 1 ? release : 'sr_changed' });
  const changed = await run('test', '--file', 'old.txt', '--missing', 'bad.csv');
  assert.equal(changed.code, 1);
  assert.match(changed.stderr, /release changed/);
  await assert.rejects(access(file('bad.csv')));
});

test('large lists have bounded text and complete JSON, with nothing added', async () => {
  const rows = Array.from({ length: 20000 }, (_, i) => ({ ...row, source: '/old' + i }));
  const base = { live: 'sr_live', preview: release, total: rows.length };
  fake.handlers['redirects.list'] = ({ cursor }) => {
    const start = Number(cursor ?? 0);
    return {
      ...base,
      rows: rows.slice(start, start + 100),
      cursor: start + 100 < rows.length ? String(start + 100) : null,
    };
  };
  const text = await run('list');
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /19985 more/);
  assert.ok(text.stdout.length < 2000);
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { BIN, CLEAN_ENV } = await import('./helpers/cli.js');
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [BIN, 'redirects', 'list', '--site', 'docs', '--json'],
    {
      cwd: home.cwd,
      env: { ...CLEAN_ENV, ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN },
      maxBuffer: 16000000,
    },
  );
  assert.deepEqual(JSON.parse(stdout), { ...base, rows, cursor: null });
});

test('check reads all problems for JSON and refuses a changed fingerprint', async () => {
  const problem = { kind: 'omitted', at, column: null, code: 'MISSING', fix: 'Choose a page.' };
  const check = {
    accepted: true,
    rows: 2,
    omitted: 2,
    errors: 0,
    notes: 0,
    examples: [],
    release,
    configured: true,
    fingerprint: 'one',
    skipped: [],
    total: 2,
    problems: [problem],
  };
  fake.handlers['redirects.check'] = ({ cursor }) => ({ ...check, cursor: cursor ? null : 'next' });
  const json = await run('check', '--exit-code', '--json');
  assert.equal(json.code, 2, json.stderr);
  assert.deepEqual(json.json, { ...check, cursor: null, problems: [problem, problem] });
  fake.handlers['redirects.check'] = () => ({ ...check, accepted: false, errors: 1, cursor: null, total: 1 });
  const refused = await run('check');
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /The table was refused\.[\s\S]*foliwake preview --redirects/);
  fake.handlers['redirects.check'] = ({ cursor }) => ({
    ...check,
    cursor: cursor ? null : 'next',
    fingerprint: cursor ? 'two' : 'one',
  });
  assert.equal((await run('check', '--all')).code, 1);
});

async function listen(t, answer) {
  const server = createServer(answer);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('only the chosen site receives paths, even on an RPC redirect', async (t) => {
  const received = [];
  const elsewhere = await listen(t, (req, res) => {
    received.push(req.url);
    res.end();
  });
  const seen = [];
  const url = await listen(t, (req, res) => {
    seen.push([req.method, req.url, req.headers.authorization]);
    res.writeHead(307, { location: elsewhere + '/next' }).end();
  });
  const direct = (...args) => runCli(['redirects', 'test', '--url', url, ...args], { env: home.env, cwd: home.cwd });
  const out = await direct(elsewhere + '/old?q=secret', '--json');
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(out.json, { path: '/old', status: 307, location: elsewhere + '/next' });
  for (const bad of [elsewhere.replace('http:', ''), '/\\elsewhere', '//example.org/a']) {
    assert.equal((await direct(bad)).code, 1);
  }
  assert.deepEqual(seen, [['HEAD', '/old', undefined]]);
  const rpc = await run('test', '/old', '--server', url);
  assert.equal(rpc.code, 1);
  assert.equal(seen.at(-1)[0], 'POST');
  assert.deepEqual(received, []);
});

test('a listener asking for a pause stops the file and no partial missing file is written', async (t) => {
  const seen = [];
  const url = await listen(t, (req, res) => {
    seen.push(req.url);
    res.writeHead(seen.length === 1 ? 404 : 429).end();
  });
  await writeFile(file('crawl.txt'), '/one\n/two\n/three');
  const result = await runCli(
    ['redirects', 'test', '--file', 'crawl.txt', '--url', url, '--missing', 'partial.csv', '--json'],
    { env: home.env, cwd: home.cwd },
  );
  assert.equal(result.code, 1, result.stderr);
  assert.deepEqual(seen, ['/one', '/two']);
  assert.match(result.stderr, /Only the first 2 of 3/);
  assert.deepEqual(
    result.json.map((row) => row.status),
    [404, 429],
  );
  await assert.rejects(access(file('partial.csv')));
});

test('a single redirect names the matching row, an unavailable table never counts as missing', async () => {
  const answer = {
    release,
    reason: 'redirect',
    status: 301,
    source: '/old',
    destination: '/new',
    match: { source: '/old', at },
  };
  fake.handlers['redirects.testBatch'] = () => ({ release, answers: [answer] });
  const text = await run('test', '/old');
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /301 \/old → \/new \(content\/moves.csv row 3\)/);
  assert.deepEqual((await run('test', '/old', '--json')).json, answer);
  const unavailable = { ...absent, reason: 'unavailable', status: 503 };
  fake.handlers['redirects.testBatch'] = () => ({ release, answers: [unavailable] });
  const result = await run('test', '/old', '--exit-code', '--json');
  assert.equal(result.code, 1);
  assert.deepEqual(result.json, unavailable);
});

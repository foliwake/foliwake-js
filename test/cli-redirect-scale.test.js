import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { BIN, CLEAN_ENV, cliHome } from './helpers/cli.js';
import { FAKE_TOKEN, startFakeCoreServer } from './helpers/fake-core-server.js';

const total = 100_000;
const release = 'sr_preview';
const at = { source: 'content', path: 'moves.csv', tab: null, row: 2 };
const pattern = '/archive/*';
const sourceOf = (i) => '/archive/guide-' + String(i).padStart(5, '0');
const targetOf = (source) => source.replace('/archive/', '/books/');
let fake, home;

before(async () => {
  home = await cliHome();
  fake = await startFakeCoreServer();
});

after(async () => {
  await fake.close();
  await home.cleanup();
});

// Measure the command alone. The server and the assertions on its output run in this process.
async function run(t, ...args) {
  const env = { ...CLEAN_ENV, ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  const meter = "process.on('exit', () => console.error('peak', process.resourceUsage().maxRSS))";
  const options = ['--max-old-space-size=192', '--import', 'data:text/javascript,' + encodeURIComponent(meter)];
  const command = [BIN, 'redirects', ...args, '--site', 'docs'];
  const start = performance.now();
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [...options, ...command], {
    cwd: home.cwd,
    env,
    maxBuffer: 48 * 1024 * 1024,
    timeout: 60_000,
  });
  const seconds = ((performance.now() - start) / 1000).toFixed(2);
  const peak = /peak (\d+)/.exec(stderr);
  assert.ok(peak, stderr);
  const memory = (Number(peak[1]) / 1024).toFixed(1);
  t.diagnostic(`${args.join(' ')} took ${seconds} s, peak RSS ${memory} MiB`);
  return stdout;
}

function rowAt(i) {
  const source = sourceOf(i);
  return { source, destination: targetOf(source), status: 301, exactOnly: false, at: { ...at, row: i + 2 } };
}

test('list returns all 100,000 rows across 1,000 pinned pages within a bounded heap', async (t) => {
  fake.handlers['redirects.list'] = ({ cursor }) => {
    const start = Number(cursor ?? 0);
    const rows = Array.from({ length: 100 }, (_, i) => rowAt(start + i));
    const next = start + rows.length;
    return { live: 'sr_live', preview: release, total, rows, cursor: next < total ? String(next) : null };
  };
  const result = JSON.parse(await run(t, 'list', '--json'));
  assert.equal(fake.rpcCalls('redirects.list').length, 1000);
  assert.equal(result.cursor, null);
  assert.equal(result.total, total);
  assert.equal(result.rows.length, total);
  for (const [i, row] of result.rows.entries()) assert.deepEqual(row, rowAt(i));
});

function answer(source) {
  return {
    release,
    status: 301,
    reason: 'redirect',
    source,
    destination: targetOf(source),
    match: { source, pattern, at },
  };
}

test('a CSV of 100,000 addresses keeps every match in order and prints a short summary', async (t) => {
  const rows = Array.from({ length: total }, (_, i) => `${sourceOf(i)},${targetOf(sourceOf(i))},301`);
  await writeFile(path.join(home.cwd, 'old.csv'), 'Source,Destination,Status\n' + rows.join('\n'));
  fake.handlers['redirects.testBatch'] = ({ addresses }) => ({ release, answers: addresses.map(answer) });
  const text = await run(t, 'test', '--file', 'old.csv');
  assert.match(text, /100000 addresses, 0 pages, 100000 redirects/);
  assert.match(text, /\/archive\/\* matched 100000 addresses/);
  assert.ok(text.length < 500);
  const result = JSON.parse(await run(t, 'test', '--file', 'old.csv', '--json'));
  assert.equal(fake.rpcCalls('redirects.testBatch').length, 200);
  assert.equal(result.release, release);
  assert.equal(result.answers.length, total);
  for (const [i, entry] of result.answers.entries()) assert.deepEqual(entry, answer(sourceOf(i)));
});

test('rollback can show all changes between two disjoint tables of 100,000 rows', async () => {
  const { rollbackPlanLines } = await import('../packages/cli/dist/render/rollback-plan.js');
  const rows = Array.from({ length: 2 * total }, (_, i) => ({
    change: i < total ? 'removed' : 'added',
    withheld: true,
  }));
  const lines = rollbackPlanLines(
    { pages: [], code: { changes: false }, redirects: { changes: true, complete: true, total: rows.length, rows } },
    true,
  );
  assert.equal(lines.length, rows.length + 3);
  assert.equal(lines[3], '  removed restricted address');
  assert.equal(lines.at(-1), '  added restricted address');
});

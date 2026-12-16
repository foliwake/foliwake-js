// `foliwake index build` and `index verify` of @foliwake/cli: the files and the answers of the engine's own command
// (test/fixtures/index-command/, written by tools/index-command-fixtures.mjs), without a server, a sign-in or Docker.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';

import { sha256 } from '../tools/indexed-file-sync.mjs';
import {
  BUILDS,
  FIXTURES,
  REFUSALS,
  keyArgs,
  refusalArgs,
  refusalFolder,
  SORTED_ARGS,
  sortedTable,
  sortedTableWithTwin,
} from './fixtures/index-command/cases.mjs';
import { verifyFile } from '../packages/cli/dist/index-command/verify.js';
import { BIN, runCli } from './helpers/cli.js';

const ANSWERS = JSON.parse(readFileSync(path.join(FIXTURES, 'answers.json'), 'utf8'));
const T = { timeout: 120_000 };
const CONFIG = 'foliwake.config.json';
const [STOPS] = BUILDS;

let folder;
beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'foliwake-index-command-'));
  for (const name of ['dataset.json', 'stops.csv']) cpSync(path.join(FIXTURES, name), path.join(folder, name));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const index = (args, env = {}) => runCli(['index', ...args], { cwd: folder, env });
const at = (name) => path.join(folder, name);
const write = (name, value) => writeFileSync(at(name), typeof value === 'string' ? value : JSON.stringify(value));
/** The words of an error without the frame and the line breaks that fit it to a terminal. */
const words = (stderr) => stderr.replaceAll(/\s*›\s*/g, ' ').replaceAll(/\s+/g, ' ').trim();

describe('index build', T, () => {
  for (const { name, args } of BUILDS) {
    test(`${name}: the file and the answer of the engine`, async () => {
      const run = await index([...args, '--json']);
      assert.equal(run.code, 0, run.stderr);
      assert.deepEqual(readFileSync(at(`${name}.fwix`)), readFileSync(path.join(FIXTURES, `${name}.fwix`)));
      assert.deepEqual(run.json, ANSWERS.builds[name]);
      assert.deepEqual(readdirSync(folder).sort(), ['dataset.json', `${name}.fwix`, 'stops.csv'].sort());
    });
  }

  test('what a person reads; two inputs in another order give the same bytes', async () => {
    const [header, ...rows] = readFileSync(at('stops.csv'), 'utf8').trimEnd().split(/\r\n(?=s\d)/);
    write('one.csv', [header, ...rows.slice(200).reverse()].join('\n'));
    write('two.csv', [header, ...rows.slice(0, 200)].join('\n'));
    const run = await index(['build', 'one.csv', 'two.csv', ...STOPS.args.slice(2)]);
    assert.equal(run.code, 0, run.stderr);
    const { rows: read, notPublic, records } = ANSWERS.builds.stops;
    assert.match(run.stdout, /^Built .*stops\.fwix: dataset stops, file stops\n/);
    assert.ok(run.stdout.includes(`rows read ${read}, not public ${notPublic}, records ${records}\n`), run.stdout);
    assert.match(run.stdout, /no secret check: no site configuration here\n$/);
    assert.deepEqual(readFileSync(at('stops.fwix')), readFileSync(path.join(FIXTURES, 'stops.fwix')));
  });

  test('a table larger than --memory is sorted in files: the bytes of the engine, and no file is left', async () => {
    const { answer, sha256: expected, refusal } = ANSWERS.sorted;
    assert.ok(answer.sort.runs > 1 && answer.sort.mergePasses > 0, 'the engine sorted it in files');
    mkdirSync(at('work'));
    write('sorted.csv', sortedTable());
    const run = await index([...SORTED_ARGS, '--json']);
    assert.deepEqual(run.json, answer, run.stderr);
    assert.equal(sha256(readFileSync(at('sorted.fwix'))), expected);
    assert.deepEqual(readdirSync(at('work')), []);

    write('sorted.csv', sortedTableWithTwin());
    const refused = await index([...SORTED_ARGS, '--json']);
    assert.equal(refused.json.error.message.split('\n')[0], refusal);
    assert.equal(sha256(readFileSync(at('sorted.fwix'))), expected, 'the file of the build before');
    assert.deepEqual(readdirSync(at('work')), []);
    assert.ok(!readdirSync(folder).some((name) => name.includes('staging')));
  });

  test('a command line that cannot be run: exit status 2', async () => {
    const noInput = await index(['build', ...STOPS.args.slice(2)]);
    assert.equal(noInput.code, 2);
    assert.equal(words(noInput.stderr), 'Error: name at least one input file (or - for standard input)');
    const blockSize = await index([...STOPS.args, '--block-size', '5k']);
    assert.equal(blockSize.code, 2);
    assert.equal(words(blockSize.stderr), 'Error: --block-size is a power of two from 4k to 1m');
    assert.equal((await index(['build', 'stops.csv'])).code, 2);
  });
});

describe('an input that is refused', T, () => {
  let inputs;
  before(() => (inputs = refusalFolder()));
  after(() => rmSync(inputs, { recursive: true, force: true }));

  const CSV_WORDS = /CSV|header|delimiter/;
  const HAS_ROW = /\b(rows?|record) \d/;

  /** How rows are counted is said where the line has a number of one, in the words of the format. */
  function assertCounting(line, advice, isCsv) {
    if (!isCsv) assert.doesNotMatch(advice, CSV_WORDS);
    if (!HAS_ROW.test(line)) return assert.doesNotMatch(advice, /counted from 1/);
    const counted = isCsv ? /counted from 1 without the header line.*record 1 is the header line/ : /one JSON object/;
    return assert.match(advice, counted);
  }

  for (const { name, jsonl } of REFUSALS) {
    test(`${name}: the engine's line first, then what to do; the file that was there stays`, async () => {
      writeFileSync(path.join(inputs, 'out.fwix'), 'before');
      const run = await runCli(['index', ...refusalArgs(name), '--json'], { cwd: inputs });
      const { code, message } = ANSWERS.refusals[name];
      assert.equal(run.code, code);
      const [line, ...next] = run.json.error.message.split('\n');
      assert.equal(line, message);
      assert.match(next.at(-1), /run the command again; nothing was written to --out\.$/);
      assertCounting(line, next.join(' '), jsonl === undefined);
      assert.equal(readFileSync(path.join(inputs, 'out.fwix'), 'utf8'), 'before');
      assert.deepEqual(readdirSync(inputs).filter((file) => file.includes('staging')), []);
    });
  }

  const adviceFor = async (name) => words((await runCli(['index', ...refusalArgs(name)], { cwd: inputs })).stderr);

  test('a key column under another name: the text says what to compare', async () => {
    const csv = await adviceFor('a key column with another name');
    assert.match(csv, /compare the header line with the column names .* separator needs --delimiter\./);
    const jsonl = await adviceFor('JSONL: no key in the first object');
    assert.match(jsonl, /compare the names in the object with the column names/);
  });

  test('a CSV and a JSONL file together: words that are right for both', async () => {
    const good = 'good.csv';
    writeFileSync(path.join(inputs, good), 'id,is_public\nz,true\n');
    for (const name of ['JSONL: no key in the first object', 'JSONL: a key twice']) {
      const [, jsonl, ...rest] = refusalArgs(name);
      const run = await runCli(['index', 'build', jsonl, good, ...rest], { cwd: inputs });
      const text = words(run.stderr);
      assert.match(text, /ROW_INVALID: .* the header line of a CSV file is not counted\./);
      assert.doesNotMatch(text, /delimiter|compare the header line|record 1|one JSON object/);
    }
    assert.match(await adviceFor('JSONL: a key twice'), /one JSON object/);
  });
});

describe('index build --key: one table, without a dataset document', T, () => {
  let inputs;
  before(() => (inputs = refusalFolder()));
  after(() => rmSync(inputs, { recursive: true, force: true }));

  for (const { name } of REFUSALS) {
    test(`${name}: the words of the engine, and nothing more`, async () => {
      const run = await runCli(['index', ...keyArgs(name), '--json'], { cwd: inputs });
      const { code, message } = ANSWERS.byKey[name];
      assert.equal(run.code, code, run.stderr);
      assert.equal(run.json.error?.message, message);
    });
  }

  test('what a person reads: the columns first, then the file', async () => {
    const run = await index(['build', 'stops.csv', '--key', 'id', '--out', 'content/data/stops.fwix']);
    assert.equal(run.code, 0, run.stderr);
    const [columns, built, key] = run.stdout.split('\n');
    assert.equal(columns, 'These 7 columns become public: id, line, name, lat, lng, opened, is_public');
    assert.match(built, /^Built content\/data\/stops\.fwix: 400 rows, \d+ bytes, checked\. Tag: stops\/1$/);
    assert.equal(key, 'Look rows up by id.');
  });

  test('a column that looks personal: nothing is built, and the commands to copy are whole lines', async () => {
    write('shops.csv', 'id,city,phone\n1,Batumi,555\n');
    const args = ['build', 'shops.csv', '--key', 'id', '--out', 'shops.fwix'];
    const run = await index(args, { npm_command: 'exec' });
    assert.equal(run.code, 1);
    assert.equal(run.stdout, '');
    const lines = run.stderr.split('\n');
    assert.equal(lines[0], 'This column looks like personal data: phone');
    assert.ok(lines.includes('  npx foliwake index build shops.csv --key id --columns id,city --out shops.fwix'));
    assert.ok(lines.includes('  npx foliwake index build shops.csv --key id --columns id,city,phone --out shops.fwix'));
    assert.ok(!readdirSync(folder).includes('shops.fwix'));
  });

  test('a project folder with a configuration: the rows are compared with its credentials', async () => {
    write(CONFIG, { version: 1, sites: [{ id: 'demo', previewTokenEnv: 'DEMO_TOKEN' }] });
    const args = ['build', 'stops.csv', '--key', 'id', '--out', 'k.fwix'];
    const found = await index(args, { DEMO_TOKEN: 'Central' });
    assert.match(found.stderr, /^stops\.csv, row 2: the column "name" holds a password or key of this site\./);
    const clean = await index(args, { DEMO_TOKEN: 'not in the table' });
    assert.match(clean.stdout, /\nsecret check: 1 credential value\(s\) of .*\.\n$/);
  });
});

describe('the check against credential values', T, () => {
  const SECRET = 'Central';
  const site = (more) => ({ version: 1, sites: [{ id: 'demo', ...more }] });
  const cache = site({ cache: { providers: [{ kind: 'x', purgeTokenEnv: 'DEMO_PURGE' }] } });
  const source = site({ sources: [{ id: 'content', credentials: { key: 'DEMO_PURGE' } }] });

  test('a value that the configuration names is found, wherever it is named; the value is never printed', async () => {
    for (const config of [cache, source]) {
      write(CONFIG, config);
      const run = await index(STOPS.args, { DEMO_PURGE: SECRET });
      assert.equal(run.code, 1);
      assert.match(words(run.stderr), /SECRET_IN_ROW: row \d+: column "title" holds a configured credential or secret/);
      assert.ok(!run.stderr.includes(SECRET));
    }
  });

  test('in JSONL: the refusal has no words about CSV', async () => {
    write(CONFIG, cache);
    write('rows.jsonl', `${JSON.stringify({ id: 'a', name: SECRET, is_public: 'true' })}\n`);
    const run = await index(['build', 'rows.jsonl', ...STOPS.args.slice(2)], { DEMO_PURGE: SECRET });
    assert.equal(run.code, 1);
    assert.match(words(run.stderr), /SECRET_IN_ROW: row 1: .* a row is one JSON object\./);
    assert.doesNotMatch(run.stderr, /CSV|header|delimiter/);
    assert.ok(!readdirSync(folder).includes('stops.fwix'));
  });

  test('the configuration of a folder, of FOLIWAKE_CONFIG and of --config; the answer counts the values', async () => {
    const env = { DEMO_PURGE: 'not in the data' };
    write('other.json', cache);
    for (const [args, more] of [[['--config', 'other.json'], {}], [[], { FOLIWAKE_CONFIG: 'other.json' }]]) {
      const run = await index([...STOPS.args, ...args], { ...env, ...more });
      assert.match(run.stdout, /secret check: 1 credential value\(s\) of .*other\.json\n$/);
    }
    write(CONFIG, site({}));
    assert.match((await index(STOPS.args, env)).stdout, /secret check: 0 credential value\(s\) of /);
    const both = await index(STOPS.args, { ...env, FOLIWAKE_CONFIG: 'other.json' });
    assert.equal(both.code, 1);
    assert.match(both.stderr, /CONFIG_CONFLICT/);
  });

  test('a configuration that cannot be checked stops the build: the check is never weaker without a word', async () => {
    const cases = [
      ['{', /CONFIG_INVALID: .*: not JSON/],
      [{ version: 1, siteStore: {} }, /CONFIG_INVALID: .*keeps its sites and their credentials in a database/],
      [site({ previewTokenEnv: 'the secret itself' }), /CONFIG_INVALID: .*"previewTokenEnv" must be the name/],
    ];
    for (const [config, refusal] of cases) {
      write(CONFIG, config);
      const run = await index(STOPS.args);
      assert.equal(run.code, 1);
      assert.match(words(run.stderr), refusal);
    }
  });

  test('a storage without key names uses the default variables', async () => {
    write(CONFIG, site({ storage: { endpoint: 'https://s3.example' } }));
    const run = await index(STOPS.args, { FOLIWAKE_S3_SECRET_KEY: SECRET });
    assert.match(run.stderr, /SECRET_IN_ROW/);
  });

  test('what would hide a credential from the check is refused; the file that was there stays', async () => {
    const cases = [
      [site({ storage: { accessKeyEnv: 'DEMO_KEY' } }), /declare both "storage\.accessKeyEnv" and "storage\.secret/],
      [site({ storage: { secretKeyEnv: 'DEMO_KEY' } }), /declare both/],
      [site({ storage: 'https://s3.example' }), /"storage" must be an object/],
      [site({ sources: [{ id: 'content', credentials: ['DEMO_KEY'] }] }), /"credentials" must be an object/],
      [{ version: 1, sites: { demo: {} } }, /"sites" must be a list of objects/],
    ];
    write('stops.fwix', 'before');
    for (const [config, refusal] of cases) {
      write(CONFIG, config);
      const run = await index(STOPS.args, { FOLIWAKE_S3_SECRET_KEY: SECRET });
      assert.equal(run.code, 1);
      assert.match(words(run.stderr), refusal);
      assert.equal(readFileSync(at('stops.fwix'), 'utf8'), 'before');
    }
  });
});

test('Ctrl-C while the build reads: the file that was there stays, and nothing else', T, async () => {
  write('stops.fwix', 'before');
  const args = [BIN, 'index', 'build', '-', '--format', 'csv', ...STOPS.args.slice(2), '--work', folder];
  const child = spawn(process.execPath, args, { cwd: folder, timeout: 60_000, stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.write('id,line,name,lat,lng,opened,is_public\n');
  const exited = once(child, 'exit');
  while (readdirSync(folder).length < 5) await new Promise((go) => setTimeout(go, 50));
  child.kill('SIGINT');
  assert.deepEqual((await exited)[0], 130);
  assert.deepEqual(readdirSync(folder).sort(), ['dataset.json', 'stops.csv', 'stops.fwix']);
  assert.equal(readFileSync(at('stops.fwix'), 'utf8'), 'before');
});

describe('index verify', T, () => {
  const good = path.join(FIXTURES, 'stops.fwix');

  test('a good file: its counts and its key, no progress for a small one', async () => {
    const run = await index(['verify', good]);
    assert.equal(run.code, 0, run.stderr);
    const { records, blocks, bytes } = ANSWERS.builds.stops;
    const [first, ...rest] = run.stdout.split('\n');
    assert.equal(first, `${good}: valid (fwix/2, fwix-writer/1, tag stops/1)`);
    const counts = `  ${records} records, ${blocks} blocks, 1 index level(s), ${bytes} bytes`;
    assert.deepEqual(rest, [counts, '  key id:string; payload row-json/1', '']);
    assert.equal(run.stderr, '');
  });

  test('the progress never goes back, also when the check returns to the index for its next page', async () => {
    const file = path.join(FIXTURES, '../indexed-file/vectors/two-levels.fwix');
    const seen = [];
    const { leaves, header } = await verifyFile(file, (done, total) => seen.push([done, total]));
    assert.ok(leaves > 1, 'an index of several pages');
    assert.deepEqual(seen, seen.toSorted(([a], [b]) => a - b));
    assert.deepEqual(seen.at(-1), [header.fileSize, header.fileSize]);
  });

  test('a changed byte, a file cut off, another file, no file', async () => {
    const bytes = readFileSync(good);
    writeFileSync(at('cut.fwix'), bytes.subarray(0, -10));
    bytes[bytes.length - 40] ^= 1;
    writeFileSync(at('changed.fwix'), bytes);
    const cases = [
      ['changed.fwix', /^Error: DAMAGED: block \d.* Build it again, or copy it again\.$/],
      ['cut.fwix', /^Error: DAMAGED: .* Build it again, or copy it again\.$/],
      ['stops.csv', /^Error: NOT_FWIX: .* makes one from CSV or JSONL\.$/],
      ['missing.fwix', /^Error: ENOENT: /],
    ];
    for (const [file, refusal] of cases) {
      const run = await index(['verify', file]);
      assert.equal(run.code, 1, file);
      assert.match(words(run.stderr), refusal);
    }
  });
});

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { cliHome } from './helpers/cli.js';
import { redirectTables } from '../packages/cli/dist/redirects/tables.js';
import { contentScan, contentPush, contentTables } from '../packages/cli/dist/project-files.js';

const config = `version: 1
redirects:
  from:
    - path: moves.csv
    - {source: articles, path: more.csv}
    - {source: news, path: Publishing, tab: Moves}
`;

test('only CSV inputs in the pushed source are private project tables', () => {
  assert.deepEqual(redirectTables(config, 'content'), ['moves.csv']);
  assert.deepEqual(redirectTables(config, 'articles'), ['more.csv']);
  assert.deepEqual(redirectTables(config, 'news'), []);
  assert.deepEqual(redirectTables(null, 'content'), []);
  assert.throws(() => redirectTables('redirects: [', 'content'), /site.yaml/);
});

test('project uploads use the committed redirect and collection settings together', async (t) => {
  const home = await cliHome();
  t.after(home.cleanup);
  const previous = process.env.PATH;
  const script = `#!/bin/sh
case "$*" in
  "ls-tree revision -- collections/") printf '100644 blob abc\\tcollections/events.json\\n' ;;
  "ls-tree --name-only revision -- site.yaml") echo site.yaml ;;
  "show revision:collections/events.json") echo '{"from":{"path":"events.csv"}}' ;;
  "show revision:site.yaml") cat committed.yaml ;;
  *) exit 1 ;;
esac
`;
  await writeFile(path.join(home.cwd, 'git'), script, { mode: 0o700 });
  await writeFile(path.join(home.cwd, 'committed.yaml'), config);
  await writeFile(path.join(home.cwd, 'site.yaml'), config.replace('moves.csv', 'uncommitted.csv'));
  process.env.PATH = home.cwd + path.delimiter + previous;
  t.after(() => {
    process.env.PATH = previous;
  });
  assert.deepEqual(await contentTables(home.cwd, 'content', 'revision'), {
    all: ['events.csv', 'moves.csv'],
    redirects: ['moves.csv'],
  });
  assert.deepEqual(await contentTables(home.cwd, 'articles', 'revision'), {
    all: ['more.csv'],
    redirects: ['more.csv'],
  });
});

test('large CSV goes inline, oversized folder or explicit pointer stops before any blob request', async (t) => {
  const home = await cliHome();
  t.after(home.cleanup);
  const folder = path.join(home.cwd, 'content');
  await mkdir(folder);
  const write = (file, size) => writeFile(path.join(folder, file), Buffer.alloc(size, 65));
  const calls = [];
  const target = {
    site: 'docs',
    origin: 'http://127.0.0.1:9',
    token: 'test',
    fetch: (...args) => {
      calls.push(args);
      throw new Error('unexpected transfer');
    },
  };
  const push = async () =>
    contentPush(await contentScan(home.cwd), target, { out() {}, err() {} }, redirectTables(config, 'content'));
  await write('index.md', 100);
  await write('moves.csv', 499900);
  const { files } = await push();
  assert.deepEqual(
    files.map((file) => file.path),
    ['index.md', 'moves.csv'],
  );
  assert.equal(Buffer.from(files[1].data, 'base64').length, 499900);
  await write('moves.csv', 499901);
  await assert.rejects(push(), /moves.csv.*500,000.*Google Sheets/);
  await write('sound.mp3', 270000);
  await assert.rejects(push(), /moves.csv.*500,000.*Google Sheets/);
  await write('moves.csv.ptr', 20);
  await assert.rejects(push(), /cannot be a pointer/);
  assert.deepEqual(calls, []);
});

test('100,000 moves across two CSVs need a synced source before any upload', async (t) => {
  const home = await cliHome();
  t.after(home.cleanup);
  const folder = path.join(home.cwd, 'content');
  await mkdir(folder);
  await writeFile(path.join(folder, 'index.md'), '# Home');
  await writeFile(path.join(folder, 'other.mp3'), Buffer.alloc(300_000));
  const tables = ['first.csv', 'second.csv'];
  for (const file of tables) {
    const rows = Array.from({ length: 50_000 }, (_, i) => `/old/${file}/${i},/new/${i},301`);
    await writeFile(path.join(folder, file), 'Source,Destination,Status\n' + rows.join('\n'));
  }
  let calls = 0;
  const target = {
    site: 'docs',
    origin: 'http://127.0.0.1:9',
    token: 'test',
    fetch() {
      calls++;
      throw new Error('unexpected transfer');
    },
  };
  const scan = await contentScan(home.cwd);
  await assert.rejects(
    contentPush(scan, target, { out() {}, err() {} }, tables),
    /500,000 bytes.*synced folder.*100,000 rows.*redirects.from.*preview --redirects.*No files were uploaded/,
  );
  assert.equal(calls, 0);
});

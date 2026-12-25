// `foliwake inspect page`: the input it sends, the text of an answer (a missing file, a partial reading, a
// comparison), exit codes, and its flags for the server's own limits.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';

import * as answers from './fixtures/cli-answers.js';
import { cliHome, runCli } from './helpers/cli.js';
import { FAKE_TOKEN, failure, startFakeCoreServer } from './helpers/fake-core-server.js';

const GRAPH = JSON.parse(await readFile(new URL('./fixtures/storage-graph.json', import.meta.url), 'utf8'));
const { SR } = answers;

describe('inspect page', () => {
  let fake;
  let home;
  let env;
  let answer = () => GRAPH;
  before(async () => {
    const handlers = { 'sites.list': () => answers.sitesList, 'sites.storageGraph': (input) => answer(input) };
    fake = await startFakeCoreServer({ handlers });
    home = await cliHome();
    env = { ...home.env, FOLIWAKE_SERVER: fake.origin, FOLIWAKE_TOKEN: FAKE_TOKEN };
  });
  after(async () => {
    await fake.close();
    await home.cleanup();
  });
  const inspect = (...args) => runCli(['inspect', 'page', ...args], { env, cwd: home.cwd });
  const lastInput = () => fake.rpcCalls('sites.storageGraph').at(-1).input;

  test('pages by path and by ID; live and no comparison unless asked', async () => {
    const run = await inspect('/guide/start', 'id:guide-maps', 'about');
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(lastInput(), {
      site: 'my-site',
      pages: [{ path: '/guide/start' }, { id: 'guide-maps' }, { id: 'about' }],
      channel: 'live'
    });
    await inspect('/', '--at', SR, '--diff', '--refresh', '--max-checks', '50', '--timeout', '2m');
    const { at, diff, refresh, limits } = lastInput();
    assert.deepEqual(
      { at, diff, refresh, limits },
      { at: SR, diff: true, refresh: true, limits: { checks: 50, timeMs: 120_000 } }
    );
    await inspect('/', '--preview');
    assert.equal(lastInput().channel, 'preview');
  });

  test('the text: what the page uses, the missing file, how far it looked; a missing file is exit 0', async () => {
    const run = await inspect('/guide/start');
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /^Release {4}sr_0+2 · live now · 2026-01-02T00:00:00\.000Z$/m);
    assert.match(run.stdout, /^guide-start {2}\/guide\/start$/m);
    assert.match(run.stdout, /^ {2}body +present +9\.1 kB {2}blobs\/sha256\/3+ {2}kept by live$/m);
    assert.match(run.stdout, /^ {2}image copy +MISSING +- {2}media\/5+\.webp {2}needed by live$/m);
    assert.match(run.stdout, /^Checked {4}2 of 2 files checked, 1 missing$/m);
    assert.match(run.stdout, /1 release looked at \(stopped by: time\)$/m);
  });

  test('--json is the answer as it is', async () => {
    assert.deepEqual((await inspect('/guide/start', '--json')).json, GRAPH);
  });

  test('a comparison, an address without a page, and files that were not checked', async () => {
    const nodes = {
      added: ['object:media/a.webp'],
      removed: ['object:media/b.webp'],
      changed: [{ id: 'entry:guide-start', fields: ['rendering'] }]
    };
    const diff = {
      schema: 'foliwake.storage-graph-diff/1',
      state: 'complete',
      base: SR,
      target: SR,
      nodes,
      edges: { added: [], removed: [] },
      baseNodes: [],
      baseEdges: []
    };
    const presence = { ...GRAPH.coverage.presence, checkable: 40, stoppedBy: 'checks' };
    const selectors = [...GRAPH.selectors, { given: { path: '/nowhere' }, pageId: null, status: 'unresolved' }];
    answer = () => ({ ...GRAPH, diff, selectors, coverage: { ...GRAPH.coverage, presence } });
    const { stdout } = await inspect('/guide/start', '/nowhere', '--diff');
    answer = () => GRAPH;
    assert.match(stdout, new RegExp(`^Changes since ${SR}$`, 'm'));
    assert.match(stdout, /^ {2}\+ media\/a\.webp\n {2}- media\/b\.webp\n {2}~ page record guide-start: rendering$/m);
    assert.match(stdout, /^\/nowhere\n {2}no page has this address$/m);
    assert.match(stdout, /^Checked {4}2 of 40 files checked, 1 missing \(stopped by: checks\)$/m);
  });

  test('what could not be read is said where it matters, and never as missing', async () => {
    const [page, ...rest] = GRAPH.nodes;
    const nodes = [{ ...page, problems: [{ code: 'RECORD_INVALID' }] }, ...rest];
    const records = { total: 2, present: 0, missing: 0, failed: 1, unchecked: 1 };
    const presence = { ...GRAPH.coverage.presence, state: 'partial', failed: 1, records, stoppedBy: 'store-failed' };
    const stoppedBy = { live: null, preview: null, operations: 'database' };
    const retention = { ...GRAPH.coverage.retention, operations: 'incomplete', stoppedBy };
    const graph = { ...GRAPH.coverage.graph, state: 'incomplete', stoppedBy: null };
    const selectors = [
      { given: { id: 'guide-start' }, pageId: 'guide-start', status: 'unknown' },
      { given: { path: '/old' }, pageId: null, status: 'unknown' }
    ];
    answer = () => ({ ...GRAPH, nodes, selectors, coverage: { ...GRAPH.coverage, graph, presence, retention } });
    const { stdout } = await inspect('guide-start', '/old');
    answer = () => GRAPH;
    assert.match(stdout, /^guide-start {2}\/guide\/start\n {2}what the release says about this page cannot be read$/m);
    assert.match(stdout, /^\/old\n {2}the record of this page could not be read$/m);
    assert.equal(stdout.match(/could not be read|cannot be read/g).length, 3, 'each said once');
    assert.match(stdout, /^Graph {6}incomplete: a record cannot be read$/m);
    assert.match(stdout, /, 1 could not be checked, 2 of 2 uses records not read \(stopped by: store-failed\)$/m);
    assert.match(stdout, /operations incomplete \(stopped by: database\), 1 release looked at/);
  });

  test('what keeps each file, and how far the search went, are said apart', async () => {
    const [page, entry, ...objects] = GRAPH.nodes;
    const at = objects.findIndex((node) => node.roles?.includes('body'));
    const kept = { reasons: [], reasonCount: 3, counts: { history: 3 } };
    const nodes = [page, entry, ...objects.with(at, { ...objects[at], referencedBy: kept })];
    answer = () => ({ ...GRAPH, nodes });
    const { stdout } = await inspect('/guide/start');
    answer = () => GRAPH;
    assert.match(stdout, /^ {2}body .* kept by 3 earlier releases$/m, 'history alone, though live was looked at too');
    assert.match(stdout, /^Looked at {2}live covered, /m);
    assert.doesNotMatch(stdout, /^Kept by/m);
  });

  test('a uses record that is there and cannot be used is not simply present', async () => {
    const problems = [{ code: 'RECORD_INVALID' }];
    const uses = { kind: 'object', presence: 'present', size: 9, roles: ['uses'], problems };
    const nodes = [...GRAPH.nodes, { ...uses, id: 'object:u', key: 'uses/u.json' }];
    const edges = [...GRAPH.edges, { id: 'e', from: 'entry:guide-start', to: 'object:u' }];
    answer = () => ({ ...GRAPH, nodes, edges });
    const { stdout } = await inspect('/guide/start');
    answer = () => GRAPH;
    assert.match(stdout, /^ {2}uses record +present .*uses\/u\.json {2}\[RECORD_INVALID\]$/m);
    assert.match(stdout, /^Checked .*, 1 uses record cannot be used$/m);
  });

  test('only a release found in the history is called an earlier live one', async () => {
    const TEXTS = {
      proven: /· an earlier live release/,
      unverified: /· not known whether it was live: the history could not be read/,
      'beyond-capacity': /· not known whether it was live: not found/,
      broken: /· not known whether it was live: the history is broken/
    };
    for (const [membership, text] of Object.entries(TEXTS)) {
      answer = () => ({ ...GRAPH, release: { ...GRAPH.release, current: false, membership } });
      const { stdout } = await inspect('/guide/start', '--at', SR);
      assert.match(stdout.split('\n')[0], text, membership);
    }
    answer = () => GRAPH;
  });

  test('a control character in a name is shown, never sent to the terminal; --json keeps it', async () => {
    const name = 'a\u001b[31m\u202eb\nc.csv';
    const nodes = GRAPH.nodes.map((node) => (node.roles?.includes('body') ? { ...node, names: [name] } : node));
    answer = () => ({ ...GRAPH, nodes });
    const { stdout } = await inspect('/guide/start');
    const { json } = await inspect('/guide/start', '--json');
    answer = () => GRAPH;
    assert.ok(stdout.includes('a\\u001b[31m\\u202eb\\u000ac.csv'), stdout);
    assert.doesNotMatch(stdout, /[\u001b\u202e]/);
    assert.deepEqual(json.nodes, nodes);
  });

  test('refusals: a wrong time is exit 2, what the server refuses is exit 1', async () => {
    assert.equal((await inspect('/', '--timeout', 'soon')).code, 2);
    assert.equal((await inspect()).code, 2);
    answer = () => {
      throw failure('INSPECT_BUSY', 'busy', 'A storage graph of this site is still being read.');
    };
    const busy = await inspect('/');
    answer = () => GRAPH;
    assert.equal(busy.code, 1);
    assert.match(busy.stderr.replace(/\s*\n\s*(›\s*)?/g, ' '), /still being read/);
  });
});

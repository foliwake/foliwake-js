// The data file kinds of `foliwake preview` from a project folder: the list is generated from the engine's registry
// (tools/data-kinds-sync.mjs), indexed files (.fwix) included; what a push does not carry is named, and so is a kind
// the server has and this CLI does not. A server's refusal of pages is printed page by page.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';

import { DATA_KINDS } from '../packages/cli/dist/files/data-kinds.js';
import { isPushedFile, pointedFormatOf, unknownKinds } from '../packages/cli/dist/files/data-paths.js';
import { publishProject } from '../packages/cli/dist/project-publish.js';
import { previewProject } from '../packages/cli/dist/project-preview.js';
import { kindsModule } from '../tools/data-kinds-sync.mjs';
import { operation } from './fixtures/cli-answers.js';

const run = promisify(execFile);
const SITE = 'my-site';
const SERVER = 'http://127.0.0.1:9';
const RELEASE = `sr_${'1'.repeat(32)}`;
const KINDS_FILE = new URL('../packages/cli/src/files/data-kinds.ts', import.meta.url);
const VECTOR = new URL('./fixtures/indexed-file/vectors/two-levels.fwix', import.meta.url);
const LIMITS = { geojson: {}, audio: {}, text: {}, indexed: {}, image: {} };

describe('the kinds', () => {
  test('the list is what the sync tool writes, never edited by hand', async () => {
    assert.equal(await readFile(KINDS_FILE, 'utf8'), kindsModule(DATA_KINDS));
  });

  test('an indexed file is pushed, and goes by pointer when it is large', () => {
    assert.equal(isPushedFile('data/stops.fwix'), true);
    assert.equal(pointedFormatOf('data/stops.fwix').contentType, 'application/vnd.foliwake.fwix');
  });

  test('a kind only the server knows is told apart from images and known kinds', () => {
    assert.deepEqual(unknownKinds(Object.keys(LIMITS)), []);
    assert.deepEqual(unknownKinds([...Object.keys(LIMITS), 'video']), ['video']);
  });
});

/** A fake core of one site; `limits`: the kinds its status names; `sync`, `publish`: those operations' answers. */
function fakeCore({ limits = LIMITS, sync, publish } = {}) {
  const pushes = [];
  const previewed = operation('preview', { siteRelease: RELEASE, diagnostics: [] });
  const operations = new Map([
    ['sync', sync ?? operation('sync', { results: [] })],
    ['preview', previewed],
    ['publish', publish],
  ]);
  const core = {
    sources: {
      list: async () => ({ sources: [{ id: 'content', plugin: 'cli-push', selected: null }] }),
      push: async (input) => {
        pushes.push(input);
        return { id: 'sync', site: SITE };
      },
    },
    operations: { wait: async ({ id }) => operations.get(id) },
    sites: {
      status: async () => ({ live: { site_release: RELEASE }, preview: null, previewVersion: null, files: { limits } }),
      list: async () => ({ sites: [{ id: SITE, previewUrl: '-' }] }),
    },
    channels: {
      preview: async () => ({ id: 'preview', site: SITE }),
      changes: async () => ({ pages: [{ id: 'data', path: '/data', change: 'changed' }], onlyLive: [] }),
      publish: async () => ({ id: 'publish', site: SITE }),
    },
  };
  return { core, pushes };
}

describe('preview and publish of a linked folder', () => {
  let root;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-indexed-files-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function project(files) {
    const cwd = await mkdtemp(path.join(root, 'site-'));
    const git = (args) => run('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd });
    await writeFile(path.join(cwd, 'styles.css'), 'body{}\n');
    await git(['init', '--quiet']);
    await git(['add', 'styles.css']);
    await git(['commit', '--quiet', '-m', 'code']);
    for (const [file, bytes] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(cwd, 'content', file)), { recursive: true });
      await writeFile(path.join(cwd, 'content', file), bytes);
    }
    await mkdir(path.join(cwd, '.foliwake'));
    const link = JSON.stringify({ server: SERVER, site: SITE, org: 'acme-org' });
    await writeFile(path.join(cwd, '.foliwake', 'connection.json'), link);
    return cwd;
  }

  async function preview(cwd, fake, options = {}) {
    const out = [];
    const err = [];
    const io = { out: (text = '') => out.push(text), err: (text = '') => err.push(text), callerFor: () => fake.core };
    const env = { ...process.env, FOLIWAKE_CONFIG_DIR: root };
    const outcome = await previewProject({ cwd, env, ...options }, io);
    return { outcome, out: out.join('\n'), err: err.join('\n') };
  }

  test('an indexed file beside its page is in the push, byte for byte', async () => {
    const bytes = await readFile(VECTOR);
    const fake = fakeCore();
    const result = await preview(await project({ 'index.md': '[Stops](./stops.fwix)\n', 'stops.fwix': bytes }), fake);
    assert.equal(result.outcome.exit, 0, result.err);
    const sent = fake.pushes[0].files.find((file) => file.path === 'stops.fwix');
    assert.deepEqual(Buffer.from(sent.data, 'base64'), bytes);
    assert.doesNotMatch(result.err, /Not sent/);
  });

  test('files of other types and symbolic links are named, not left out without a word', async () => {
    const cwd = await project({ 'index.md': '# Home\n', 'plan.docx': 'x', 'a.geojson': '{}', '.hidden': 'x' });
    await symlink(path.join(cwd, 'styles.css'), path.join(cwd, 'content', 'b.csv'));
    const result = await preview(cwd, fakeCore());
    assert.equal(result.outcome.exit, 0, result.err);
    assert.match(result.err, /Not sent: b\.csv \(a symbolic link\), plan\.docx\. A preview takes .*\.geojson.*\.fwix/);
    assert.doesNotMatch(result.err, /hidden|does not know/);
  });

  test('a kind of the server that this CLI does not know: named, with the way to get it', async () => {
    const cwd = await project({ 'index.md': '# Home\n', 'clip.mp4': 'x' });
    const result = await preview(cwd, fakeCore({ limits: { ...LIMITS, video: {} } }));
    assert.match(result.err, /Not sent: clip\.mp4/);
    assert.match(result.err, /files of the kind video, which this version of foliwake does not know: update it/);
  });

  const problem = { code: 'CONTENT_DATA_INVALID', severity: 'error', line: 3, message: 'stops.fwix is not valid.' };
  const refusal = { code: 'REFUSED', message: 'The pages were refused.' };

  test('pages the server does not take: each page with its reason; --verbose adds the engine text', async () => {
    const attempt = {
      source: 'content',
      status: 'rejected',
      accepted: false,
      code: problem.code,
      message: 'the engine text',
      attempt: 4,
      items: [],
      diagnostics: [{ ...problem, source: 'content', origin: { kind: 'file', file: 'index.md', line: 3 }, fix: null }],
    };
    const sync = { ...operation('sync', { results: [attempt] }, 'failed'), error: refusal };
    const cwd = await project({ 'index.md': '# Home\n' });
    const plain = await preview(cwd, fakeCore({ sync }));
    assert.equal(plain.outcome.exit, 1);
    assert.match(plain.err, /REFUSED[\s\S]*index\.md/);
    assert.match(plain.err, /line 3: stops\.fwix is not valid\.\s+\[CONTENT_DATA_INVALID\]/);
    assert.doesNotMatch(plain.err, /the engine text/);
    const verbose = await preview(cwd, fakeCore({ sync }), { verbose: true });
    assert.match(verbose.err, /attempt 4[\s\S]*engine: the engine text/);
  });

  test('a refused publication names the file, the line and the reason', async () => {
    const diagnostics = [{ ...problem, file: 'data.md', column: 1, fix: 'Build the file again.' }];
    const publish = { ...operation('publish', { diagnostics }, 'failed'), error: refusal };
    const fake = fakeCore({ publish });
    const err = [];
    const io = { out: () => {}, err: (text = '') => err.push(text), callerFor: () => fake.core };
    const cwd = await project({ 'data.md': '---\nid: data\n---\n' });
    const outcome = await publishProject({ cwd, env: {}, paths: [], expect: RELEASE, yes: true, confirm: null }, io);
    assert.equal(outcome.exit, 1);
    assert.match(err.join('\n'), /data\.md\n.*line 3: stops\.fwix is not valid\..*\n.*Build the file again\./);
  });
});

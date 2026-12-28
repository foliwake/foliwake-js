// The data file kinds of `foliwake preview` from a project folder: the list is generated from the engine's registry
// (tools/data-kinds-sync.mjs), indexed files (.fwix) included; what a push does not carry is named, and so is a kind
// the server has and this CLI does not. A server's refusal of pages is printed page by page.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { DATA_KINDS, LARGE_FILE_BYTES } from '../packages/cli/dist/files/data-kinds.js';
import { isPushedFile, pointedFormatOf, unknownKinds } from '../packages/cli/dist/files/data-paths.js';
import { publishProject } from '../packages/cli/dist/project-publish.js';
import { previewProject } from '../packages/cli/dist/project-preview.js';
import { kindsModule } from '../tools/data-kinds-sync.mjs';
import { operation } from './fixtures/cli-answers.js';
import { goodVideo } from './helpers/video.js';

const run = promisify(execFile);
const SITE = 'my-site';
const SERVER = 'http://127.0.0.1:9';
const RELEASE = `sr_${'1'.repeat(32)}`;
const KINDS_FILE = new URL('../packages/cli/src/files/data-kinds.ts', import.meta.url);
const SYNC_TOOL = fileURLToPath(new URL('../tools/data-kinds-sync.mjs', import.meta.url));
const VECTOR = new URL('./fixtures/indexed-file/vectors/two-levels.fwix', import.meta.url);
const LIMITS = { geojson: {}, audio: {}, text: {}, indexed: {}, image: {} };

describe('the kinds', () => {
  test('the list has the form the sync tool writes', async () => {
    assert.equal(await readFile(KINDS_FILE, 'utf8'), kindsModule(DATA_KINDS, LARGE_FILE_BYTES));
  });

  test('--check tells a registry with other kinds from the same one, and writes nothing', async () => {
    const checkout = await mkdtemp(path.join(os.tmpdir(), 'foliwake-registry-'));
    try {
      const registry = path.join(checkout, 'dist/files/kinds.js');
      await mkdir(path.dirname(registry), { recursive: true });
      const limits = path.join(path.dirname(registry), 'limits.js');
      const check = async (kinds, largeFileBytes = LARGE_FILE_BYTES) => {
        await writeFile(limits, `export const WHOLE_VALIDATION_MAX = ${largeFileBytes};\n`);
        const source = `export const DATA_KINDS = ${JSON.stringify(kinds)};\n`;
        await writeFile(registry, source);
        return run(process.execPath, [SYNC_TOOL, checkout, '--check']).then(
          () => 0,
          (error) => error.code,
        );
      };
      const before = await readFile(KINDS_FILE, 'utf8');
      const glb = { ext: '.glb', contentType: 'model/gltf-binary', validate: 'head' };
      const scene = { id: 'scene', availability: 'allow', formats: [glb] };
      const otherType = DATA_KINDS.map((kind) => ({
        ...kind,
        formats: kind.formats.map((each) => ({ ...each, contentType: 'application/octet-stream' })),
      }));
      await writeFile(path.join(checkout, 'package.json'), '{"type":"module"}');
      assert.equal(await check(DATA_KINDS), 0);
      assert.equal(await check([...DATA_KINDS, scene]), 1);
      assert.equal(await check(DATA_KINDS.slice(1)), 1);
      assert.equal(await check(otherType), 1);
      assert.equal(await check(DATA_KINDS, 2 * LARGE_FILE_BYTES), 1);
      assert.equal(await readFile(KINDS_FILE, 'utf8'), before);
    } finally {
      await rm(checkout, { recursive: true, force: true });
    }
  });

  test('an indexed file is pushed, and goes by pointer when it is large', () => {
    assert.equal(isPushedFile('data/stops.fwix'), true);
    assert.equal(pointedFormatOf('data/stops.fwix').contentType, 'application/vnd.foliwake.fwix');
  });

  test('a kind only the server knows is told apart from images and known kinds', () => {
    assert.deepEqual(unknownKinds(Object.keys(LIMITS)), []);
    assert.deepEqual(unknownKinds([...Object.keys(LIMITS), 'scene']), ['scene']);
  });
});

/** A fake core of one site; `limits`: the kinds its status names; `sync`, `built`, `publish`: the answers of the
 * sync, the preview and the publication. */
function fakeCore({ limits = LIMITS, sync, built, publish } = {}) {
  const pushes = [];
  const previewed = operation('preview', { siteRelease: RELEASE, diagnostics: [] });
  const operations = new Map([
    ['sync', sync ?? operation('sync', { results: [] })],
    ['preview', built ?? previewed],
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

  test('every file left out is named once, however many there are', async () => {
    const others = Array.from({ length: 12 }, (_, i) => `doc-${String(i).padStart(2, '0')}.docx`);
    const files = Object.fromEntries(others.map((file) => [file, 'x']));
    const cwd = await project({ 'index.md': '# Home\n', 'a.geojson': '{}', '.hidden': 'x', ...files });
    await symlink(path.join(cwd, 'styles.css'), path.join(cwd, 'content', 'b.csv'));
    const result = await preview(cwd, fakeCore());
    assert.equal(result.outcome.exit, 0, result.err);
    for (const file of others) assert.equal(result.err.split(file).length, 2, file);
    assert.match(result.err, /b\.csv \(a symbolic link\)/);
    assert.equal(result.err.split('Not sent').length, 2, 'the explanation once');
    assert.doesNotMatch(result.err, /hidden|does not know/);
    const expected = [
      { path: 'b.csv', reason: 'symlink' },
      ...others.map((file) => ({ path: file, reason: 'type' })),
    ];
    assert.deepEqual(result.outcome.notSent, expected);
  });

  describe('a file of a kind that not every server has', () => {
    const CLIP = goodVideo('a turn');
    const files = { 'index.md': '# Home\n', 'clip.mp4': CLIP, 'my clip.mp4': CLIP };

    test('is left out, whatever its name, where the server names no such kind; the pages are sent', async () => {
      for (const limits of [LIMITS, undefined]) {
        const fake = fakeCore();
        const status = { live: { site_release: RELEASE }, preview: null, previewVersion: null };
        fake.core.sites.status = async () => ({ ...status, files: limits === undefined ? null : { limits } });
        const result = await preview(await project(files), fake);
        assert.equal(result.outcome.exit, 0, result.err);
        assert.deepEqual(
          fake.pushes[0].files.map((file) => file.path),
          ['index.md'],
        );
        assert.match(result.err, /names no such kind of files for the site: [^\n]*:\n {2}clip\.mp4\n {2}my clip\.mp4/);
        assert.deepEqual(result.outcome.notSent, [
          { path: 'clip.mp4', reason: 'type' },
          { path: 'my clip.mp4', reason: 'type' },
        ]);
      }
    });

    test('is a data file like any other where the server names it', async () => {
      const served = { limits: { ...LIMITS, video: {} } };
      const fake = fakeCore(served);
      const result = await preview(await project({ 'index.md': '# Home\n', 'a/clip.mp4': CLIP }), fake);
      assert.equal(result.outcome.exit, 0, result.err);
      const sent = fake.pushes[0].files.map((file) => [file.path, file.data]);
      assert.deepEqual(sent[0], ['a/clip.mp4', CLIP.toString('base64')]);
      assert.deepEqual([sent.length, result.outcome.notSent], [2, []]);

      const named = await preview(await project(files), fakeCore(served));
      assert.equal(named.outcome.exit, 1);
      assert.match(named.err, /my clip\.mp4: the push cannot carry this path/);
    });
  });

  test('kinds only the server knows: a fact, no promise, and nothing when only a link was left out', async () => {
    const limits = { ...LIMITS, scene: {} };
    const cwd = await project({ 'index.md': '# Home\n', 'clip.glb': 'x' });
    const result = await preview(cwd, fakeCore({ limits }));
    assert.match(result.err, /kinds of data files that foliwake \S+ does not know: scene\. It cannot tell/);
    assert.doesNotMatch(result.err, /update/i);
    assert.deepEqual(result.outcome.unknownKinds, ['scene']);

    const linked = await project({ 'index.md': '# Home\n' });
    await symlink(path.join(linked, 'styles.css'), path.join(linked, 'content', 'b.csv'));
    const onlyLink = await preview(linked, fakeCore({ limits }));
    assert.deepEqual(onlyLink.outcome.unknownKinds, []);
    assert.doesNotMatch(onlyLink.err, /scene/);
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

  test('a preview the server cannot build: each problem with its line, code and fix', async () => {
    const diagnostics = [{ ...problem, file: 'data.md', column: 1, fix: 'Build the file again.' }];
    const built = { ...operation('preview', { diagnostics }, 'failed'), error: refusal };
    const cwd = await project({ 'index.md': '# Home\n', 'plan.docx': 'x' });
    const result = await preview(cwd, fakeCore({ built }));
    assert.equal(result.outcome.exit, 1);
    assert.match(result.err, /data\.md\n.*line 3: stops\.fwix is not valid\.\s+\[CONTENT_DATA_INVALID\]/);
    assert.match(result.err, /Build the file again/);
    assert.equal(result.outcome.problems[0].code, problem.code);
    assert.equal(result.outcome.problems[0].hint, 'Build the file again.');
    assert.deepEqual(result.outcome.notSent, [{ path: 'plan.docx', reason: 'type' }], 'known after a refusal too');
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

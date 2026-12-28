// `foliwake asset` of @foliwake/cli with videos (mp4), against a fake server: a site that takes them, one that does not
// allow them, a server that is older than the kind, a name that is a download already, and a broken file, of which no
// byte is sent. The check itself is test/cli-video-check.test.js.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { pointerBytes } from '../packages/cli/dist/files/pointer.js';
import { assetHome } from './helpers/asset-project.js';
import { PART_BYTES, SITE, sha256Of, startFilesApi } from './helpers/fake-files-api.js';
import { contentOf, listOf, twoSites } from './helpers/media-copy.js';
import { cutVideo, goodVideo, lateVideo } from './helpers/video.js';

const VIDEO = goodVideo('a turn');
const OTHER = goodVideo('another turn');
const pointerOf = (bytes, type) => pointerBytes({ sha256: sha256Of(bytes), bytes: bytes.length, type });
const AS_FILE = 'To keep the file as it is, unchecked and only to be downloaded, add it with';

describe('foliwake asset, videos', { timeout: 300_000 }, () => {
  let api;
  let home;
  before(async () => {
    api = await startFilesApi();
    home = await assetHome(api);
  });
  after(async () => {
    await api?.close();
    await home?.cleanup();
  });
  beforeEach(() => api.reset());

  const catalog = () => api.state.catalog;
  const sent = () => api.state.requests.filter((request) => request.startsWith('PUT'));
  async function ran(project, args, code = 0) {
    const run = await project.asset(args);
    assert.equal(run.code, code, run.stderr);
    return run;
  }
  const add = ['add', 'turn.mp4', '--as', 'video/turn'];

  describe('a site that takes them', () => {
    test('a video is an item of its kind, linked by its title', async () => {
      const project = await home.folder({ 'turn.mp4': VIDEO });
      const run = await ran(project, [...add, '--title', 'The turn']);
      assert.equal(
        run.stdout,
        `turn.mp4: added as video/turn (${VIDEO.length} B sent)\n  [The turn](asset:video/turn)\n`,
      );
      assert.doesNotMatch(run.stderr, /Note:|not checked/);
      const { file } = catalog().requests.find(({ name }) => name === 'media.create').input;
      assert.deepEqual(file, { sha256: sha256Of(VIDEO), bytes: VIDEO.length, ext: 'mp4' });
      assert.equal(catalog().find('video/turn').kind, 'video');
    });

    test('ls, show, a new version and fetch', async () => {
      const project = await home.folder({ 'turn.mp4': VIDEO, 'new.mp4': OTHER });
      await ran(project, add);
      const listed = await ran(project, ['ls', '--type', 'video']);
      assert.match(listed.stdout, /^video\/turn +video +mp4 \d+ B +v1\n$/);
      const other = await ran(project, ['add', 'new.mp4', '--as', 'video/turn'], 1);
      assert.match(other.stderr, /"video\/turn" shows another video\. Add --update to make this file its new version/);
      await ran(project, ['add', 'new.mp4', '--as', 'video/turn', '--update']);
      assert.match((await ran(project, ['show', 'video/turn'])).stdout, /v2 \(current\): mp4, /);
      await mkdir(path.join(project.cwd, 'here'));
      const fetched = await ran(project, ['fetch', '--item', 'video/turn', '--to', 'here/turn.mp4', '--json']);
      assert.equal(fetched.json.kind, 'video');
      assert.deepEqual(await readFile(path.join(project.cwd, 'here/turn.mp4')), OTHER);
      const sha256 = sha256Of(OTHER);
      const cached = path.join(home.env.FOLIWAKE_CACHE_DIR, 'files', 'sha256', sha256.slice(0, 2), sha256);
      assert.deepEqual(await readFile(cached), OTHER, 'where `foliwake dev` reads it');
    });

    test('one larger than a part goes in parts', async () => {
      const large = goodVideo(Buffer.alloc(2 * PART_BYTES, 7));
      const project = await home.folder({ 'turn.mp4': large });
      await ran(project, add);
      assert.equal(sent().length, 3);
      assert.deepEqual(api.state.stored.get(`${sha256Of(large)}.mp4`), large);
    });

    test('an index at the end is noted, and the video is sent all the same', async () => {
      const project = await home.folder({ 'turn.mp4': lateVideo() });
      const run = await ran(project, add);
      assert.match(run.stderr, /^Note: turn\.mp4: its index \(moov\) stands after the pictures, so it starts late\./m);
      assert.match(
        run.stderr,
        /`ffmpeg -i \.\/turn\.mp4 -map 0 -c copy -movflags \+faststart \.\/turn\.faststart\.mp4`/,
      );
      assert.equal(catalog().find('video/turn').kind, 'video');
      const asFile = await ran(project, ['add', 'turn.mp4', '--as', 'file/turn', '--as-file']);
      assert.doesNotMatch(asFile.stderr, /Note:/, 'a download plays nowhere');
    });

    test('a broken one is refused before a byte is sent, with the way to keep it', async () => {
      const project = await home.folder({ 'turn.mp4': cutVideo() });
      const run = await ran(project, [...add, '--json'], 1);
      assert.match(run.stderr, /^Error: turn\.mp4: CONTENT_DATA_INVALID: The file is cut off or damaged: .*\. Export/m);
      assert.ok(run.stderr.includes(`${AS_FILE} --as video/turn --as-file.`), run.stderr);
      assert.equal(run.json.failed[0].code, 'CONTENT_DATA_INVALID');
      assert.deepEqual([sent(), api.state.stored.size, catalog().items.length], [[], 0, 0]);
      await ran(project, [...add, '--as-file']);
      assert.equal(catalog().find('video/turn').kind, 'file');
    });
  });

  describe('a site that does not allow them', () => {
    beforeEach(() => (catalog().videos = 'not-allowed'));

    async function refusal(entry) {
      api.state.entry = entry;
      const project = await home.folder({ 'turn.mp4': VIDEO });
      const run = await ran(project, add, 1);
      assert.deepEqual([sent(), catalog().items.length], [[], 0], 'it does not become a download');
      assert.doesNotMatch(run.stderr, /fwdl/);
      return run.stderr;
    }
    const settingTo = (list) =>
      `foliwake site set --site ${SITE} --server ${api.origin} --expect 7 files.allow '${list}'`;
    const commandWith = (list) => `An admin allows it with \`${settingTo(list)}\`.`;

    test('the setting with the kinds it has, what to update first, and the other way', async () => {
      const text = await refusal({ files: { allow: ['text', 'indexed'] } });
      const [, error, hint, advice] = text.trimEnd().split('\n');
      assert.match(
        error,
        /^Error: turn\.mp4: FILE_KIND_NOT_ALLOWED: The media catalog of this site does not take a video/,
      );
      assert.ok(hint.startsWith(commandWith('["text","indexed","video"]')), hint);
      assert.match(hint, /update every Foliwake engine that writes the site: .* first video, .* cannot be undone/);
      assert.equal(advice, `${AS_FILE} --as video/turn --as-file.`);
    });

    test('a site without the setting, and one that has it under its older name', async () => {
      const command = `foliwake site set --site ${SITE} --server ${api.origin} --expect 7`;
      const none = await refusal({});
      assert.ok(none.includes(`\`${command} files '{"allow":["video"]}'\``), none);
      const older = await refusal({ data: { allow: ['.csv'] } });
      assert.ok(older.includes(`\`${command} data.allow '[".csv",".mp4"]'\``), older);
    });

    test('settings that this sign-in may not read, or that name the kind already: how to look', async () => {
      for (const entry of [null, { files: { allow: ['video'] } }]) {
        const text = await refusal(entry);
        assert.match(
          text,
          /with `foliwake site show --site docs --server \S+`\. The list `files\.allow` needs "video"/,
        );
        assert.match(text, /older setting `data` needs "\.mp4" in `data\.allow`/);
        assert.doesNotMatch(text, /site set/);
        assert.match(text, /update every Foliwake engine/);
      }
    });

    test('--as-file takes it', async () => {
      const project = await home.folder({ 'turn.mp4': VIDEO });
      await ran(project, [...add, '--as-file']);
      assert.equal(catalog().find('video/turn').kind, 'file');
    });
  });

  describe('a server older than the kind', () => {
    beforeEach(() => (catalog().videos = 'unknown'));

    test('is told as that, with the way that works', async () => {
      const project = await home.folder({ 'turn.mp4': VIDEO });
      const run = await ran(project, [...add, '--json'], 1);
      const older = `${api.origin} does not know videos: its Foliwake engine is older than this command.`;
      assert.ok(run.stderr.includes(`Error: turn.mp4: ${older} Update the server.\n`), run.stderr);
      assert.ok(run.stderr.includes(`${AS_FILE} --as video/turn --as-file.`), run.stderr);
      assert.equal(run.json.failed[0].code, 'MEDIA_KIND_UNSUPPORTED');
      assert.deepEqual(sent(), []);
      await ran(project, [...add, '--as-file']);
      const listed = await ran(project, ['ls', '--type', 'video'], 1);
      assert.ok(listed.stderr.includes(older), listed.stderr);
      assert.match((await ran(project, ['ls'])).stdout, /^video\/turn +file +mp4 /);
    });

    test('takes every other file as before', async () => {
      const project = await home.folder({ 'a.mp3': 'ID3 a recording', 'a.pdf': '%PDF' });
      await ran(project, ['add', 'a.mp3', '--as', 'a']);
      await ran(project, ['add', 'a.pdf', '--as', 'b']);
      assert.deepEqual(
        catalog().items.map(({ kind }) => kind),
        ['audio', 'file'],
      );
    });
  });

  test('a name that is a download already needs --as-file, also for the same file', async () => {
    const project = await home.folder({ 'turn.mp4': VIDEO, 'new.mp4': OTHER });
    await ran(project, [...add, '--as-file']);
    const before = sent().length;
    for (const args of [add, ['add', 'new.mp4', '--as', 'video/turn', '--update']]) {
      const run = await ran(project, args, 1);
      const what = '"video/turn" is a download, and a video cannot be a version of it.';
      const ways = 'Add --as-file to keep this file as a download too, or make it a video under another name';
      assert.ok(run.stderr.includes(`${what} ${ways}: --as <name>.`), run.stderr);
    }
    assert.equal(sent().length, before);
    await ran(project, ['add', 'new.mp4', '--as', 'video/turn', '--as-file', '--update']);
    assert.deepEqual([catalog().find('video/turn').kind, catalog().find('video/turn').current], ['file', 2]);
  });

  describe('without --as', () => {
    test('a pointer, which status and push know', async () => {
      const large = goodVideo(Buffer.alloc(300 * 1024, 5));
      const project = await home.folder({ 'content/turn.mp4': VIDEO, 'content/large.mp4': large });
      const run = await ran(project, ['add', 'content/turn.mp4']);
      assert.doesNotMatch(run.stderr, /not checked/);
      const pointer = JSON.parse(await project.text('content/turn.mp4.ptr'));
      assert.deepEqual([pointer.type, pointer.sha256], ['video/mp4', sha256Of(VIDEO)]);
      const pushed = await ran(project, ['push', '--json']);
      assert.deepEqual(pushed.json.written, ['content/large.mp4.ptr']);
      const { json } = await ran(project, ['status', '--json']);
      const states = (json.pointers ?? json.states).map(({ path: file, store }) => [file, store]);
      assert.deepEqual(states, [
        ['large.mp4', 'present'],
        ['turn.mp4', 'present'],
      ]);
    });

    describe('push to a site that takes no videos', () => {
      const LARGE = goodVideo(Buffer.alloc(300 * 1024, 5));
      const MP3 = Buffer.alloc(300 * 1024, 6);
      const files = {
        'content/large.mp4': LARGE,
        'content/my large.mp4': LARGE,
        'content/cut.mp4': LARGE.subarray(0, -1),
        'content/small.mp4': cutVideo(),
        'content/song.mp3': MP3,
      };

      for (const code of ['FILE_KIND_NOT_ALLOWED', 'FILES_NOT_ENABLED']) {
        test(`${code}: they stay as they are, with one line, and the others are stored`, async () => {
          api.state.notTaken.set('mp4', code);
          const project = await home.folder(files);
          const run = await ran(project, ['push', '--json']);
          assert.deepEqual(run.json.leftOut, [{ kind: 'video', files: ['cut.mp4', 'large.mp4', 'my large.mp4'] }]);
          const names = 'cut.mp4, large.mp4, my large.mp4';
          const line = `Left out of content/, since site ${SITE} does not take videos: ${names}\n`;
          assert.equal(run.stderr.split(line).length, 2, run.stderr);
          assert.doesNotMatch(run.stderr, /files\.allow|small/);
          assert.deepEqual([run.json.written, run.json.problems], [['content/song.mp3.ptr'], []]);
          assert.deepEqual(sent().length > 0 && [...api.state.stored.keys()], [`${sha256Of(MP3)}.mp3`]);
        });
      }

      test('one with a pointer is wanted in the store, and refused as before', async () => {
        const project = await home.folder({ 'content/large.mp4': LARGE });
        await ran(project, ['add', 'content/large.mp4']);
        api.state.notTaken.set('mp4', 'FILE_KIND_NOT_ALLOWED');
        const run = await ran(project, ['push', '--json'], 1);
        assert.deepEqual([run.json.outcomes[0].state, run.json.leftOut], ['refused', []]);
      });

      for (const code of ['FILE_CHECK_TIMEOUT', 'FILE_CHECK_FAILED']) {
        test(`${code} is no answer: the command ends, and nothing is sent`, async () => {
          const failure = { status: 503, body: { error: { code, message: `Said ${code}.` } } };
          api.state.intercept = (request) => (request.endsWith('/batch') ? failure : undefined);
          const project = await home.folder(files);
          const run = await ran(project, ['push', '--json'], 1);
          assert.match(run.stderr, new RegExp(`Error: .*${code}`));
          assert.deepEqual([run.json.leftOut, run.json.written, sent()], [[], [], []]);
        });
      }

      test('a folder with the name of a pointer is ignored as before', async () => {
        api.state.notTaken.set('mp4', 'FILE_KIND_NOT_ALLOWED');
        const project = await home.folder({ 'content/movie.mp4.ptr/page.md': '# Hi\n' });
        assert.deepEqual((await ran(project, ['push', '--json'])).json.problems, []);
      });

      test('a small broken one is none of the business of push', async () => {
        const project = await home.folder({ 'content/small.mp4': cutVideo() });
        const run = await ran(project, ['push', '--json']);
        assert.deepEqual([run.json.problems, run.json.leftOut], [[], []]);
        assert.deepEqual(
          api.state.requests.filter((request) => /batch/.test(request)),
          [],
        );
      });
    });

    test('several refused kinds: one command for all, after the last file', async () => {
      api.state.entry = { files: { allow: ['text'] } };
      for (const ext of ['mp4', 'fwix']) api.state.notTaken.set(ext, 'FILE_KIND_NOT_ALLOWED');
      const project = await home.folder({ 'content/a.mp4': VIDEO, 'content/b.fwix': 'x', 'content/c.mp4': OTHER });
      const run = await ran(project, ['add', 'content/a.mp4', 'content/b.fwix', 'content/c.mp4'], 1);
      const command = `foliwake site set --site ${SITE} --server ${api.origin} --expect 7`;
      assert.equal(run.stderr.split('site set').length, 2, run.stderr);
      assert.ok(run.stderr.includes(`\`${command} files.allow '["text","indexed","video"]'\``), run.stderr);
      assert.ok(run.stderr.indexOf('site set') > run.stderr.indexOf('c.mp4: FILE_KIND'), 'after the last one');

      const pointed = { 'content/a.mp4.ptr': pointerOf(VIDEO, 'video/mp4') };
      const pushing = await home.folder({ ...pointed, 'content/b.fwix': Buffer.alloc(300 * 1024, 1) });
      const pushed = await ran(pushing, ['push'], 1);
      assert.equal(pushed.stderr.split('site set').length, 2, pushed.stderr);
      assert.ok(pushed.stderr.includes('["text","indexed","video"]'), pushed.stderr);
    });

    test('a broken one gets no pointer, and add and push send none of it', async () => {
      const broken = goodVideo(Buffer.alloc(300 * 1024, 5)).subarray(0, -1);
      const project = await home.folder({ 'content/turn.mp4': broken });
      const added = await ran(project, ['add', 'content/turn.mp4'], 1);
      assert.match(added.stderr, /CONTENT_DATA_INVALID: The file is cut off or damaged/);
      const pushed = await ran(project, ['push', '--json'], 1);
      assert.match(pushed.json.problems[0], /^turn\.mp4: CONTENT_DATA_INVALID: The file is cut off/);
      assert.deepEqual([pushed.json.outcomes, pushed.json.written], [[], []]);
      assert.deepEqual(await readdir(path.join(project.cwd, 'content')), ['turn.mp4']);
      assert.deepEqual(sent(), []);
    });
  });
});

describe('export and import of videos', { timeout: 200_000 }, () => {
  let sites;
  let folder;
  before(async () => {
    sites = await twoSites();
  });
  after(() => sites?.close());
  beforeEach(async () => {
    sites.reset();
    folder = await sites.newFolder();
    sites.from.put('film', [VIDEO], { format: { ext: 'mp4' } });
    sites.from.put('film-as-it-is', [VIDEO], { format: { ext: 'fwdl', original: 'mp4' } });
    const run = await sites.from.run(['export', folder]);
    assert.equal(run.code, 0, run.stderr);
  });
  const imported = () => sites.to.run(['import', folder, '--yes', '--json']);

  test('the same bytes once as a video and once as a download', async () => {
    const { items } = await listOf(folder);
    assert.deepEqual(
      items.map(({ name, kind, ext, original, file }) => [name, kind, ext, original, file]),
      [
        ['film', 'video', 'mp4', null, 'film.mp4'],
        ['film-as-it-is', 'file', 'fwdl', 'mp4', 'film-as-it-is.mp4'],
      ],
    );
    const run = await imported();
    assert.equal(run.code, 0, run.stderr);
    assert.deepEqual(contentOf(sites.to), contentOf(sites.from));
    const stored = [...sites.to.api.state.stored.keys()].sort();
    assert.deepEqual(
      stored,
      ['fwdl', 'mp4'].map((ext) => `${sha256Of(VIDEO)}.${ext}`),
    );
  });

  const REFUSING = [
    ['not-allowed', 'FILE_KIND_NOT_ALLOWED', /files\.allow'? ?.*video[\s\S]*update every Foliwake engine/],
    ['unknown', 'MEDIA_KIND_UNSUPPORTED', /does not know videos: .* older than this command[\s\S]*--as-file/],
  ];
  for (const [videos, code, message] of REFUSING) {
    test(`a site whose server says ${code}: the download is imported, the video is refused`, async () => {
      sites.to.catalog.videos = videos;
      const run = await imported();
      assert.equal(run.code, 1);
      const [film, download] = run.json.items;
      assert.deepEqual([film.state, film.code, download.outcome], ['refused', code, 'done']);
      assert.doesNotMatch(film.why, /fwdl/);
      assert.match(`${film.why}\n${run.stderr}`, message);
    });
  }

  test('a file that was broken in the folder is refused', async () => {
    await writeFile(path.join(folder, 'film.mp4'), cutVideo());
    const run = await imported();
    assert.match(run.json.items[0].why, /film\.mp4 is not the file of the list/);
  });
});

// `foliwake asset` of @foliwake/cli for files of any type in the media catalog, against a fake server: what a file
// becomes by its extension, `--as-file`, the refusals that offer it, versions of one kind, uploads in parts that go on
// after a stop, busy and older servers, and the download of an item's file. That a data file without `--as` still gets
// a pointer is test/cli-asset-add.test.js.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { appendFile, link, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { referenceOf } from '../packages/cli/dist/media/add-item.js';
import { itemFormatOf, kindOf } from '../packages/cli/dist/media/item-kinds.js';
import { newRequestId } from '../packages/cli/dist/media/requests.js';
import { createRemoteCaller } from '../packages/cli/dist/remote/remote-caller.js';
import { assetHome } from './helpers/asset-project.js';
import { BROKEN, PART_BYTES, SITE, TOKEN, sha256Of, startFilesApi } from './helpers/fake-files-api.js';

// The parser the engine reads pages with, of a package that has it: CommonMark and tables.
const parserOf = createRequire(new URL('../packages/create-foliwake/package.json', import.meta.url));
const parserModule = (name) => import(pathToFileURL(parserOf.resolve(name)).href);
const { unified } = await parserModule('unified');
const { default: remarkParse } = await parserModule('remark-parse');
const { gfmTable } = await parserModule('micromark-extension-gfm-table');
const { gfmTableFromMarkdown } = await parserModule('mdast-util-gfm-table');

/** The links and pictures of a text, with nothing but plain text in each. */
function readBack(markdown) {
  const data = { micromarkExtensions: [gfmTable()], fromMarkdownExtensions: [gfmTableFromMarkdown()] };
  const found = [];
  const visit = ({ type, url, alt, children = [] }) => {
    if (type === 'image') found.push({ type, url, text: alt });
    if (type !== 'link') return children.forEach(visit);
    assert.deepEqual([...new Set(children.map((child) => child.type))], ['text']);
    found.push({ type, url, text: children.map(({ value }) => value).join('') });
  };
  visit(unified().use(remarkParse).data(data).parse(markdown));
  return found;
}

const PDF = Buffer.from('%PDF-1.7 the manual');
const MP3 = Buffer.from('ID3 a recording');
const BROKEN_MP3 = Buffer.concat([BROKEN, Buffer.from('no recording')]);
/** Three parts, the last one short. */
const LARGE = Buffer.alloc(2 * PART_BYTES + 100, 7);
const refused = (status, code, more = {}) => ({ status, body: { error: { code, message: `Said ${code}.`, ...more } } });

describe('what a file becomes in the catalog', () => {
  const FORMATS = [
    ['a.pdf', { ext: 'fwdl', original: 'pdf' }, 'file'],
    ['A.PDF', { ext: 'fwdl', original: 'pdf' }, 'file'],
    ['page.html', { ext: 'fwdl', original: 'html' }, 'file'],
    ['a.svgz', { ext: 'fwdl', original: 'svgz' }, 'file'],
    ['LICENSE', { ext: 'fwdl', original: 'bin' }, 'file'],
    ['.profile', { ext: 'fwdl', original: 'bin' }, 'file'],
    ['a.tar.gz', { ext: 'fwdl', original: 'gz' }, 'file'],
    ['a.seventeen-letters', { ext: 'fwdl', original: 'bin' }, 'file'],
    ['a.документ', { ext: 'fwdl', original: 'bin' }, 'file'],
    ['a.MP3', { ext: 'mp3' }, 'audio'],
    ['a.csv', { ext: 'csv' }, 'text'],
    ['a.json', { ext: 'json' }, 'text'],
    ['a.txt', { ext: 'txt' }, 'text'],
    ['a.geojson', { ext: 'geojson' }, 'geojson'],
    ['a.fwix', { ext: 'fwix' }, 'indexed'],
    ['a.MP4', { ext: 'mp4' }, 'video'],
    ['a.mov', { ext: 'fwdl', original: 'mov' }, 'file'],
    ['a.jpeg', { ext: 'jpg' }, 'image'],
    ['a.SVG', { ext: 'svg' }, 'image'],
  ];
  for (const [file, format, kind] of FORMATS) {
    test(`${file}: ${kind}`, () => {
      assert.deepEqual(itemFormatOf(file), format);
      assert.equal(kindOf(format), kind);
    });
  }
  test('--as-file keeps the extension of the file, not the one its format is stored with', () => {
    assert.deepEqual(itemFormatOf('a.JPEG', true), { ext: 'fwdl', original: 'jpeg' });
    assert.deepEqual(itemFormatOf('a.mp3', true), { ext: 'fwdl', original: 'mp3' });
  });
});

describe('the Markdown of an item', () => {
  const linked = (title, more = {}) => referenceOf({ path: 'docs/a-b', kind: 'file', alt: null, title, ...more });

  test('a picture is shown, any other file is linked by its title', () => {
    for (const kind of ['audio', 'text', 'geojson', 'indexed', 'file', 'video']) {
      assert.equal(linked('The manual', { kind }), '[The manual](asset:docs/a-b)', kind);
    }
    assert.equal(linked(' '), '[a-b](asset:docs/a-b)', 'a link always has a text');
    assert.equal(linked('The arm', { kind: 'image' }), '![](asset:docs/a-b)', 'a title is no alt text');
  });

  const TEXTS = [
    'A [new] manual ]( x',
    'Terms &copy; 2026 &amp; more &#42;',
    'left | right || end|',
    'a back\\slash, \\| \\] and one at the end\\',
    '`code` and ``more',
    '*a* _b_ **c** __d__',
    '<b>bold</b> <https://a.example> <!-- x -->',
    '![x](asset:y) [z](https://a.example)',
    '# 1. - > ~~~ ~~no~~',
  ];
  for (const text of TEXTS) {
    test(`read back by the parser of pages, alone and in a table: ${text}`, () => {
      const table = (reference) => `| a | b |\n| - | - |\n| ${reference} | last |\n`;
      for (const at of [(reference) => reference, table]) {
        const link = { type: 'link', url: 'asset:docs/a-b', text };
        assert.deepEqual(readBack(at(linked(text))), [link]);
        const image = { type: 'image', url: 'asset:docs/a-b', text };
        assert.deepEqual(readBack(at(linked('', { kind: 'image', alt: text }))), [image]);
      }
    });
  }

  test('an alt text of spaces alone stays a space, by which a page says that a picture is decorative', () => {
    for (const alt of [' ', '  \n ']) assert.equal(linked('', { kind: 'image', alt }), '![ ](asset:docs/a-b)');
    assert.equal(linked('', { kind: 'image', alt: '' }), '![](asset:docs/a-b)');
    assert.equal(linked('', { kind: 'image', alt: ' An arm ' }), '![An arm](asset:docs/a-b)');
  });

  test('line breaks and spaces around the title do not break it', () => {
    const [{ text }] = readBack(linked('  one\n\n# two\r\n\tthree \u2028 four  '));
    assert.equal(text, 'one # two three four');
  });
});

describe('foliwake asset, files of any type', { timeout: 300_000 }, () => {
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
  const requests = (pattern) => api.state.requests.filter((request) => pattern.test(request));
  const currentOf = (name) => catalog().find(name).versions.at(-1);
  async function done(project, args) {
    const run = await project.asset(args);
    assert.equal(run.code, 0, run.stderr);
    return run;
  }
  async function failed(project, args, code = 1) {
    const run = await project.asset(args);
    assert.equal(run.code, code, run.stderr);
    return run;
  }

  describe('add', () => {
    test('a PDF is a download, with its own extension, and is linked by its title', async () => {
      const project = await home.folder({ 'content/manual.pdf': PDF });
      const args = ['add', 'content/manual.pdf', '--as', 'manuals/engine', '--title', 'Engine', '--tag', 'print'];
      const run = await done(project, args);
      assert.equal(
        run.stdout,
        `content/manual.pdf: added as manuals/engine (${PDF.length} B sent)\n` + '  [Engine](asset:manuals/engine)\n',
      );
      const item = catalog().find('manuals/engine');
      assert.deepEqual([item.kind, item.title, item.tags], ['file', 'Engine', ['print']]);
      assert.deepEqual([currentOf('manuals/engine').ext, currentOf('manuals/engine').original], ['fwdl', 'pdf']);
      assert.deepEqual(api.state.stored.get(`${sha256Of(PDF)}.fwdl`), PDF);
      assert.deepEqual(await readdir(path.join(project.cwd, 'content')), ['manual.pdf'], 'nothing is written');

      const again = await done(project, ['add', 'content/manual.pdf', '--as', 'manuals/engine', '--json']);
      const [added] = again.json.added;
      assert.deepEqual(
        [added.kind, added.outcome, added.sent, added.reference],
        ['file', 'unchanged', 0, '[Engine](asset:manuals/engine)'],
      );
    });

    test('a recording with --as is an item of its kind, without a pointer', async () => {
      const project = await home.folder({ 'content/a.mp3': MP3 });
      const run = await done(project, ['add', 'content/a.mp3', '--as', 'music/a', '--json']);
      assert.deepEqual([run.json.added[0].kind, run.json.added[0].reference], ['audio', '[a](asset:music/a)']);
      const { file } = catalog().requests.find(({ name }) => name === 'media.create').input;
      assert.deepEqual(file, { sha256: sha256Of(MP3), bytes: MP3.length, ext: 'mp3' });
      assert.deepEqual(await readdir(path.join(project.cwd, 'content')), ['a.mp3']);
      assert.equal(requests(/^\w+ \/(batch|[0-9a-f]{64})/).length, 0, 'not among the files of sources');
    });

    test('a file of another type without --as is refused with the way to add it; others go on', async () => {
      const project = await home.folder({ 'content/manual.pdf': PDF, 'content/a.mp3': MP3 });
      const run = await failed(project, ['add', 'content/manual.pdf', 'content/a.mp3']);
      assert.match(run.stderr, /manual\.pdf is not a data file of a kind Foliwake knows\. Add it with --as <name>/);
      assert.equal(await project.has('content/a.mp3.ptr'), true);
      assert.equal(catalog().items.length, 0);
    });

    const USAGE = [
      ['--as-file without --as', ['a.mp3', '--as-file'], /--as=.*must also be provided|--as-file/],
      ['--title for a pointer', ['a.mp3', '--title', 'x'], /--title is for items .* name a\.mp3 with --as <name>/],
      ['--alt for a PDF', ['a.pdf', '--as', 'x', '--alt', 'y'], /--alt says what a picture shows/],
      ['--alt for a picture kept as a file', ['a.png', '--as', 'x', '--as-file', '--alt', 'y'], /--alt says what/],
      ['--as for several files', ['a.pdf', 'a.mp3', '--as', 'x'], /--as names one file/],
    ];
    for (const [name, args, message] of USAGE) {
      test(`refused before anything is asked: ${name}`, async () => {
        const project = await home.folder({ 'a.pdf': PDF, 'a.mp3': MP3, 'a.png': PDF });
        const run = await failed(project, ['add', ...args], 2);
        assert.match(run.stderr, message);
        assert.deepEqual(api.state.requests, []);
      });
    }
  });

  describe('a refused file', () => {
    test('a broken recording: the way out is named and not taken; --as-file takes it', async () => {
      const project = await home.folder({ 'a.mp3': BROKEN_MP3 });
      const run = await failed(project, ['add', 'a.mp3', '--as', 'music/a']);
      assert.match(run.stderr, /^Error: a\.mp3: CONTENT_DATA_INVALID: It is not what its name says\.$/m);
      assert.match(run.stderr, /^To keep the file as it is, unchecked .* with --as music\/a --as-file\.$/m);
      assert.doesNotMatch(run.stderr, /fwdl/, 'the words of the API are not repeated');
      assert.deepEqual([catalog().items.length, api.state.stored.size], [0, 0]);

      await done(project, ['add', 'a.mp3', '--as', 'music/a', '--as-file']);
      assert.equal(catalog().find('music/a').kind, 'file');
      assert.equal(currentOf('music/a').original, 'mp3');
    });

    const WAYS_OUT = [
      ['FILE_FORMAT_UNKNOWN', 'batch'],
      ['CONTENT_DATA_INVALID', 'batch'],
      ['CONTENT_DATA_TOO_LARGE', 'batch'],
      ['FILE_ORIGINAL_ANIMATED', 'batch'],
      ['MEDIA_KIND_UNSUPPORTED', 'core'],
    ];
    const play = (code, where, bytes) => {
      const answer = { status: 'refused', code, message: `Said ${code}.` };
      if (where === 'batch') api.state.batchAnswers.set(sha256Of(bytes), [answer]);
      const failure = { code, category: 'refused', retryable: false, message: answer.message };
      if (where === 'core') catalog().intercept = (name) => (name === 'media.create' ? failure : undefined);
    };
    for (const [code, where] of WAYS_OUT) {
      test(`${code} offers --as-file, but not to a file that was sent as a download`, async () => {
        const project = await home.folder({ 'a.gif': PDF });
        play(code, where, PDF);
        const run = await failed(project, ['add', 'a.gif', '--as', 'a', '--json']);
        assert.match(run.stderr, /--as a --as-file\.$/m);
        assert.equal(run.json.failed[0].code, code);
        play(code, where, PDF);
        const second = await failed(project, ['add', 'a.gif', '--as', 'a', '--as-file']);
        assert.match(second.stderr, new RegExp(code));
        assert.doesNotMatch(second.stderr, /--as-file/);
      });
    }

    test('another refusal offers nothing', async () => {
      const project = await home.folder({ 'a.mp3': MP3 });
      catalog().put('b', [{ sha256: sha256Of(MP3), ext: 'mp3' }]);
      api.state.stored.set(`${sha256Of(MP3)}.mp3`, MP3);
      const run = await failed(project, ['add', 'a.mp3', '--as', 'a']);
      assert.match(run.stderr, /MEDIA_DUPLICATE/);
      assert.doesNotMatch(run.stderr, /--as-file/);
    });
  });

  describe('versions', () => {
    test('--update makes a version of the same kind, also of the same bytes under another extension', async () => {
      const project = await home.folder({ 'a.pdf': PDF, 'b.docx': LARGE, 'c.docx': PDF });
      await done(project, ['add', 'a.pdf', '--as', 'manual']);
      const taken = await failed(project, ['add', 'b.docx', '--as', 'manual']);
      assert.match(taken.stderr, /"manual" shows another download\. Add --update/);
      await done(project, ['add', 'b.docx', '--as', 'manual', '--update']);
      assert.deepEqual([currentOf('manual').n, currentOf('manual').original], [2, 'docx']);
      await done(project, ['add', 'a.pdf', '--as', 'manual', '--update']);
      await done(project, ['add', 'c.docx', '--as', 'manual', '--update']);
      assert.deepEqual([currentOf('manual').n, currentOf('manual').original], [4, 'docx']);
    });

    test('another kind is refused before a byte is sent, with what helps', async () => {
      const project = await home.folder({ 'a.mp3': MP3, 'a.pdf': PDF, 'a.png': PDF });
      await done(project, ['add', 'a.mp3', '--as', 'a']);
      await done(project, ['add', 'a.pdf', '--as', 'b']);
      const before = requests(/^PUT/).length;
      const CASES = [
        ['a.pdf', 'a', /"a" is a recording, and a download cannot be a version of it\. Name it --as/],
        ['a.png', 'a', /"a" is a recording, and a picture cannot/],
        [
          'a.mp3',
          'b',
          /"b" is a download, and a recording cannot .* Add --as-file to keep this file as a download too/,
        ],
      ];
      for (const [file, name, message] of CASES) {
        for (const update of [[], ['--update']]) {
          assert.match((await failed(project, ['add', file, '--as', name, ...update])).stderr, message);
        }
      }
      assert.equal(requests(/^PUT/).length, before);
      await done(project, ['add', 'a.mp3', '--as', 'b', '--as-file', '--update']);
      assert.deepEqual([currentOf('b').n, currentOf('b').original], [2, 'mp3']);
    });

    test('several pages that show it stand in the way of --update, whatever its kind', async () => {
      const project = await home.folder({ 'a.mp3': MP3, 'b.mp3': LARGE });
      await done(project, ['add', 'a.mp3', '--as', 'a']);
      catalog().shown = {
        a: [
          { id: 'one', live: true },
          { id: 'two', live: true },
        ],
      };
      const run = await failed(project, ['add', 'b.mp3', '--as', 'a', '--update']);
      assert.match(run.stderr, /used on .*2 pages, and all of them would show the new recording\. Add --all-pages/);
      assert.equal(requests(/uploads/).length, 0);
      await done(project, ['add', 'b.mp3', '--as', 'a', '--update', '--all-pages']);
      assert.equal(currentOf('a').n, 2);
    });
  });

  describe('uploads', () => {
    for (const file of ['a.zip', 'a.mp3', 'a.png']) {
      test(`a large ${file} goes in parts, and after a stop only the rest`, async () => {
        const project = await home.folder({ [file]: LARGE });
        api.state.intercept = (request) => (/parts\/2$/.test(request) ? 'destroy' : undefined);
        const cut = await failed(project, ['add', file, '--as', 'a']);
        assert.match(cut.stderr, /what the server has is not sent again/);
        assert.equal(catalog().items.length, 0);

        api.state.intercept = () => undefined;
        const again = await done(project, ['add', file, '--as', 'a', '--json']);
        assert.equal(again.json.added[0].sent, LARGE.length - PART_BYTES);
        assert.equal(requests(/^PUT \/catalog\/uploads\/up_1\/parts\/1$/).length, 1, 'the first part went once');
        assert.deepEqual([api.state.sessionsBegun, requests(/^\w+ \/uploads/).length], [1, 0]);
        assert.equal(catalog().items.length, 1);
      });
    }

    for (const code of ['STORE_BUSY', 'FILE_UPLOADS_BUSY']) {
      test(`${code} is waited out at every step`, async () => {
        const project = await home.folder({ 'a.zip': LARGE, 'a.pdf': PDF });
        const heard = new Set();
        api.state.intercept = (request) => {
          if (!request.includes('/catalog/') || heard.has(request)) return undefined;
          heard.add(request);
          return refused(503, code, { retryAfter: 0 });
        };
        await done(project, ['add', 'a.zip', '--as', 'a']);
        await done(project, ['add', 'a.pdf', '--as', 'b']);
        assert.deepEqual([...heard].map((request) => request.replace(/[0-9a-f]{64}/, '<sha256>')).sort(), [
          'GET /catalog/uploads/up_1',
          'POST /catalog/batch',
          'POST /catalog/uploads/up_1/complete',
          'PUT /catalog/<sha256>.fwdl',
          'PUT /catalog/uploads/up_1/parts/1',
          'PUT /catalog/uploads/up_1/parts/2',
          'PUT /catalog/uploads/up_1/parts/3',
        ]);
      });
    }

    test('a stored file whose check has not ended: the server is asked until it says present', async () => {
      const project = await home.folder({ 'a.zip': PDF });
      const sha256 = sha256Of(PDF);
      api.state.stored.set(`${sha256}.fwdl`, PDF);
      catalog().unverified.add(sha256);
      const verifying = { status: 'verifying', retryAfter: 0 };
      api.state.batchAnswers.set(sha256, [verifying, verifying, { status: 'present' }]);
      const run = await done(project, ['add', 'a.zip', '--as', 'a', '--json']);
      assert.deepEqual([run.json.added[0].outcome, run.json.added[0].sent], ['created', 0]);
      assert.equal(requests(/^POST \/catalog\/batch$/).length, 3);
    });

    test('a full disk of the server is told as that, and ends the work on that file only', async () => {
      const project = await home.folder({ 'content/a.png': LARGE, 'content/b.png': PDF });
      const full = { status: 'refused', code: 'FILE_SCRATCH_FULL', message: 'No room.' };
      const plays = [
        () => api.state.batchAnswers.set(sha256Of(LARGE), [full]),
        () => (api.state.intercept = (request) => (/parts\/1$/.test(request) ? refused(507, full.code) : undefined)),
      ];
      for (const play of plays) {
        api.reset();
        play();
        const run = await failed(project, ['add', 'content/a.png', 'content/b.png']);
        assert.match(run.stderr, /FILE_SCRATCH_FULL[^\n]*\nThe disk of the server itself is full/);
        assert.doesNotMatch(run.stderr, /--as-file/);
        assert.deepEqual(
          catalog().items.map(({ path: name }) => name),
          ['b'],
        );
      }
    });
  });

  describe('a file that changes while it is added', () => {
    const CHANGES = {
      'gets more bytes': (file) => appendFile(file, 'more'),
      'gets another first part': (file) => writeFile(file, Buffer.concat([Buffer.from('new'), LARGE.subarray(3)])),
    };
    for (const [what, change] of Object.entries(CHANGES)) {
      test(`${what} after they were sent: no item is given the old ones`, async () => {
        for (const [bytes, last] of [
          [LARGE, /^POST .*complete$/],
          [PDF, /^PUT /],
        ]) {
          api.reset();
          const project = await home.folder({ 'a.zip': bytes });
          api.state.intercept = async (request) => {
            if (last.test(request)) await change(path.join(project.cwd, 'a.zip'));
          };
          const run = await failed(project, ['add', 'a.zip', '--as', 'a']);
          assert.match(run.stderr, /a\.zip changed since it was read, so it was not used/);
          assert.equal(catalog().items.length, 0);
        }
      });
    }

    test('changes while a person is asked about the pages: the old version stays', async () => {
      const project = await home.folder({ 'a.mp3': MP3, 'b.mp3': PDF });
      await done(project, ['add', 'a.mp3', '--as', 'a']);
      await done(project, ['add', 'b.mp3', '--as', 'b']);
      catalog().shown = {
        a: [
          { id: 'one', live: true },
          { id: 'two', live: true },
        ],
      };
      catalog().intercept = (name) => {
        if (name === 'media.uses') writeFileSync(path.join(project.cwd, 'b.mp3'), 'other');
        return undefined;
      };
      const run = await failed(project, ['add', 'b.mp3', '--as', 'a', '--update', '--all-pages']);
      assert.match(run.stderr, /b\.mp3 changed since it was read/);
      assert.equal(currentOf('a').n, 1);
    });
  });

  describe('a file that an item shows and the storage lost', () => {
    const FILES = [
      ['a picture', 'a.png', MP3, []],
      ['a recording', 'a.mp3', MP3, []],
      ['a large recording, in parts', 'a.mp3', LARGE, []],
      ['a download', 'a.pdf', PDF, []],
      ['a recording kept as a download', 'a.mp3', MP3, ['--as-file']],
    ];
    /** All of the storage is gone, and the uploads that are over with it. */
    const loseAll = () => {
      api.state.stored.clear();
      api.state.sessions.clear();
    };
    for (const [what, file, bytes, flags] of FILES) {
      for (const update of [[], ['--update']]) {
        test(`${what}: ${['add', ...update].join(' ')} stores it again and changes no item`, async () => {
          const project = await home.folder({ [file]: bytes });
          const add = ['add', file, '--as', 'x', ...flags, ...update];
          await done(project, add);
          const [[key]] = [...api.state.stored];
          const item = structuredClone(catalog().find('x'));
          loseAll();
          const told = await done(project, add);
          assert.match(
            told.stdout,
            /already there as x, version 1; the server had lost the file, and it is stored again/,
          );
          assert.deepEqual(api.state.stored.get(key), bytes);
          assert.deepEqual(catalog().find('x'), item);

          loseAll();
          const [row] = (await done(project, [...add, '--json'])).json.added;
          assert.deepEqual([row.outcome, row.storedAgain, row.sent], ['unchanged', true, bytes.length]);
          const [same] = (await done(project, [...add, '--json'])).json.added;
          assert.deepEqual([same.outcome, same.storedAgain, same.sent], ['unchanged', undefined, 0]);
        });
      }
    }

    test('with new words both are told; push --images names the picture that it stored again', async () => {
      const project = await home.folder({ 'content/a.png': MP3, 'content/b.png': PDF });
      await done(project, ['push', '--images']);
      api.state.stored.delete(`${sha256Of(MP3)}.png`);
      const words = await done(project, ['add', 'content/a.png', '--update', '--alt', 'New']);
      assert.match(
        words.stdout,
        /a is updated, now at version 1; the server had lost the file, and it is stored again/,
      );
      api.state.stored.delete(`${sha256Of(MP3)}.png`);
      const pushed = await done(project, ['push', '--images']);
      assert.match(pushed.stdout, /^a\.png: .*stored again/m);
      assert.doesNotMatch(pushed.stdout, /b\.png/);
    });

    test('only a file that the server says it has is there already; any other answer is told, exit 1', async () => {
      const project = await home.folder({ 'a.mp3': MP3 });
      const add = ['add', 'a.mp3', '--as', 'x', '--update'];
      await done(project, add);
      const sha256 = sha256Of(MP3);
      const refusal = (code) => ({ status: 'refused', code, message: 'Not any more.' });
      for (const [code, answer] of [
        ['FILE_STORED_DIFFERENT', refusal('FILE_STORED_DIFFERENT')],
        ['CONTENT_DATA_TOO_LARGE', refusal('CONTENT_DATA_TOO_LARGE')],
        ['CHECK_UNFINISHED', { status: 'unverified', code: 'CHECK_UNFINISHED', message: 'It did not finish.' }],
      ]) {
        api.state.batchAnswers.set(sha256, [answer]);
        const run = await failed(project, add);
        assert.match(run.stderr, new RegExp(code));
        assert.doesNotMatch(run.stdout, /already there/);
      }
      for (const [status, code] of [
        [403, 'ROLE_FORBIDS'],
        [507, 'FILE_SCRATCH_FULL'],
      ]) {
        const body = { error: { code, message: 'No.' } };
        api.state.intercept = (request) => (request === 'POST /catalog/batch' ? { status, body } : undefined);
        assert.match((await failed(project, add)).stderr, new RegExp(code));
      }
    });

    const refusedAs = (status, code) => ({ status, body: { error: { code, message: 'No.' } } });
    for (const [what, bytes, pattern, answer] of [
      ['the PUT', MP3, /^PUT \/catalog\//, refusedAs(405, 'METHOD_NOT_ALLOWED')],
      ['the completion', LARGE, /complete$/, refusedAs(404, 'NOT_FOUND')],
    ]) {
      test(`after the answer "missing" a failure of ${what} is told, also one as of an older server`, async () => {
        const project = await home.folder({ 'a.mp3': bytes });
        const add = ['add', 'a.mp3', '--as', 'x', '--update'];
        await done(project, add);
        loseAll();
        api.state.intercept = (request) => (pattern.test(request) ? answer : undefined);
        const run = await failed(project, add);
        assert.doesNotMatch(run.stdout, /already there/);
        assert.equal(api.state.stored.size, 0);
      });
    }

    test('of which only the completion was left: it is stored again, though this run sends nothing', async () => {
      const project = await home.folder({ 'a.mp3': LARGE });
      const add = ['add', 'a.mp3', '--as', 'x', '--update', '--title', 'New'];
      await done(project, ['add', 'a.mp3', '--as', 'x']);
      loseAll();
      const refuse = (pattern) => (request) => (pattern.test(request) ? refusedAs(403, 'ROLE_FORBIDS') : undefined);
      api.state.intercept = refuse(/complete$/);
      await failed(project, add);
      api.state.intercept = refuse(/media\.edit$/);
      const [row] = (await failed(project, [...add, '--json'])).json.failed;
      assert.deepEqual([row.changed.storedAgain, row.sent], [true, 0]);
      assert.equal(api.state.stored.size, 1);
    });

    test('that was sent again stays in the report when the words after it are refused', async () => {
      const project = await home.folder({ 'a.mp3': MP3 });
      await done(project, ['add', 'a.mp3', '--as', 'x']);
      loseAll();
      const forbidden = { status: 403, body: { error: { code: 'ROLE_FORBIDS', message: 'No.' } } };
      api.state.intercept = (request) => (/media\.edit$/.test(request) ? forbidden : undefined);
      const run = await failed(project, ['add', 'a.mp3', '--as', 'x', '--update', '--title', 'New', '--json']);
      const [row] = run.json.failed;
      assert.deepEqual([row.changed.storedAgain, row.changed.sent, row.notSet], [true, MP3.length, ['title']]);
      assert.match(run.stderr, /This much is saved: a\.mp3: already there as x, version 1; .* it is stored again/);
    });
  });

  describe('an older server', () => {
    beforeEach(() => (catalog().takesFiles = false));

    for (const file of ['a.pdf', 'a.mp3']) {
      test(`takes no ${file}, and is named as older`, async () => {
        const project = await home.folder({ [file]: PDF });
        const run = await failed(project, ['add', file, '--as', 'a']);
        assert.match(run.stderr, /takes only pictures into its media catalog: its Foliwake engine is older/);
        assert.doesNotMatch(run.stderr, /--as-file/);
        assert.equal(api.state.stored.size, 0);
      });
    }

    test('takes pictures as before, a large one whole', async () => {
      const project = await home.folder({ 'content/a.png': LARGE });
      const run = await done(project, ['add', 'content/a.png', '--json']);
      assert.deepEqual([run.json.added[0].outcome, run.json.added[0].sent], ['created', LARGE.length]);
      assert.deepEqual(requests(/^PUT/), [`PUT /${sha256Of(LARGE)}.png`]);
      assert.match((await done(project, ['ls'])).stdout, /^a +image +png/);
    });

    test('is not asked for a lost file: a picture that is there is taken as it is', async () => {
      const project = await home.folder({ 'content/a.png': MP3 });
      await done(project, ['add', 'content/a.png']);
      const again = await done(project, ['add', 'content/a.png', '--update']);
      assert.match(again.stdout, /already there as a, version 1 \(nothing sent\)/);
      assert.equal(requests(/^PUT/).length, 1);
    });
  });

  test('ls, show, usage, trash and restore speak of every kind', async () => {
    const project = await home.folder({ 'a.pdf': PDF, 'a.mp3': MP3 });
    await done(project, ['add', 'a.pdf', '--as', 'docs/a']);
    await done(project, ['add', 'a.mp3', '--as', 'music/a']);
    assert.equal((await done(project, ['ls', '--type', 'file'])).stdout, `docs/a  file  pdf ${PDF.length} B  v1\n`);
    assert.match((await done(project, ['ls', '--type', 'audio'])).stdout, /^music\/a +audio +mp3 \d+ B +v1\n$/);
    assert.equal((await failed(project, ['ls', '--type', 'film'], 2)).stdout, '');
    const shown = await done(project, ['show', 'docs/a']);
    assert.match(shown.stdout, /v1 \(current\): pdf, 19 B; [\s\S]*\nReference: \[a\]\(asset:docs\/a\)\n$/);
    assert.doesNotMatch(shown.stdout, /Alt:|fwdl/);
    assert.equal((await done(project, ['show', 'docs/a', '--json'])).json.reference, '[a](asset:docs/a)');
    const usage = await done(project, ['usage', 'music/a', '--json']);
    assert.deepEqual([usage.json.item.kind, usage.json.pages], ['audio', 0]);
    const told = (await done(project, ['usage', 'music/a'])).stdout;
    assert.match(told, /^No page that uses asset:music\/a was found, but not everything was looked at\.\n\n/);
    assert.match(told, /^No page of .* shows it, live or in the preview\.$/m);
    assert.doesNotMatch(told, /cannot link/);
    await done(project, ['trash', 'docs/a']);
    const trashed = await failed(project, ['add', 'a.pdf', '--as', 'docs/a']);
    assert.match(trashed.stderr, /"docs\/a" is the name of a download in the trash/);
    assert.match((await done(project, ['ls', '--trash'])).stdout, /^docs\/a +file +pdf 19 B +v1 +in the trash since/);
    const restored = await done(project, ['restore', 'docs/a']);
    assert.match(restored.stdout, /out of the trash[^\n]*\n {2}\[a\]\(asset:docs\/a\)\n$/);
    assert.equal((await done(project, ['restore', 'docs/a', '--json'])).json.reference, '[a](asset:docs/a)');
  });

  test('drafts: a picture is no draft of an item of another kind', async () => {
    const project = await home.folder({ '.foliwake/drafts/a.png': PDF, 'a.mp3': MP3 });
    await done(project, ['add', 'a.mp3', '--as', 'a']);
    const run = await failed(project, ['drafts', '--json']);
    const [draft] = run.json.drafts;
    assert.deepEqual([draft.state, draft.command], ['invalid', null]);
    assert.match(draft.says, /has a recording of this name/);
    const batch = await failed(project, ['send', '--save', 'batch.json', '--json']);
    assert.equal(await project.has('batch.json'), false, batch.stderr);
  });

  describe('fetch --item', () => {
    /** Where `foliwake dev` looks for the file. */
    const cached = (bytes) => {
      const sha256 = sha256Of(bytes);
      return path.join(home.env.FOLIWAKE_CACHE_DIR, 'files', 'sha256', sha256.slice(0, 2), sha256);
    };
    const filesOfCache = () => readdir(path.dirname(cached(PDF))).catch(() => []);
    beforeEach(() => rm(home.env.FOLIWAKE_CACHE_DIR, { recursive: true, force: true }));

    async function withManual(files = {}) {
      const project = await home.folder({ 'content/manual.pdf': PDF, ...files });
      await done(project, ['add', 'content/manual.pdf', '--as', 'manuals/engine']);
      return project;
    }
    const names = async (project) =>
      (await readdir(project.cwd)).filter((name) => !['.git', '.foliwake'].includes(name));

    const downloads = () => requests(/media\/items/).length;

    test('writes the current file under its name, never over another one', async () => {
      const project = await withManual({ 'content/other.pdf': Buffer.alloc(PDF.length, 1) });
      const run = await done(project, ['fetch', '--item', 'manuals/engine']);
      assert.equal(run.stdout, `engine.pdf: version 1 of manuals/engine, ${PDF.length} B\n`);
      assert.deepEqual(await readFile(path.join(project.cwd, 'engine.pdf')), PDF);
      const before = downloads();
      for (const other of ['content/other.pdf', 'content/a.pdf']) {
        if (other === 'content/a.pdf') await symlink('manual.pdf', path.join(project.cwd, other));
        const refusal = await failed(project, ['fetch', '--item', 'manuals/engine', '--to', other]);
        assert.match(refusal.stderr, /\.pdf is there already, and nothing is written over it/);
      }
      assert.equal(downloads(), before, 'refused before it is downloaded');
      const named = await done(project, ['fetch', '--item', 'manuals/engine', '--to', 'content/b.pdf', '--json']);
      const told = { item: 'manuals/engine', kind: 'file', version: 1, sha256: sha256Of(PDF), bytes: PDF.length };
      assert.deepEqual(named.json, { ...told, file: 'content/b.pdf', written: true });
    });

    test('the file is in the cache too, once, and a change of the one here does not reach it', async () => {
      const project = await withManual();
      await done(project, ['fetch', '--item', 'manuals/engine']);
      assert.deepEqual(await readFile(cached(PDF)), PDF);
      assert.deepEqual(await filesOfCache(), [sha256Of(PDF)], 'nothing else is left there');
      await writeFile(path.join(project.cwd, 'engine.pdf'), 'edited');
      await done(project, ['fetch', '--item', 'manuals/engine', '--to', 'again.pdf']);
      assert.deepEqual(await readFile(path.join(project.cwd, 'again.pdf')), PDF);
      assert.equal(downloads(), 1, 'the second one is taken from the cache');
    });

    test('a file that is here already goes into the cache without a download', async () => {
      const project = await withManual({ 'engine.pdf': PDF });
      const run = await done(project, ['fetch', '--item', 'manuals/engine']);
      assert.equal(run.stdout, `engine.pdf: version 1 of manuals/engine, ${PDF.length} B, was here already\n`);
      assert.deepEqual(await readFile(cached(PDF)), PDF);
      assert.equal(downloads(), 0);
    });

    test('a file here that is the one of the cache by a hard link: each place gets a file of its own', async () => {
      const project = await withManual();
      const here = path.join(project.cwd, 'engine.pdf');
      await done(project, ['fetch', '--item', 'manuals/engine']);
      await rm(here);
      await link(cached(PDF), here);
      const run = await done(project, ['fetch', '--item', 'manuals/engine', '--json']);
      assert.equal(run.json.written, false);
      await writeFile(here, 'edited');
      assert.deepEqual(await readFile(cached(PDF)), PDF);
      assert.deepEqual(await filesOfCache(), [sha256Of(PDF)]);
      assert.equal(downloads(), 1);
    });

    describe('an answer of the server that names a file elsewhere', () => {
      /** The names, from the place of the cache or from here, lead to `victim` in the folder of all tests. */
      const ANSWERS = {
        sha256: (item) => (item.versions[0].sha256 = '../../victim'),
        ext: (item) => (item.versions[0].ext = '/../../victim'),
        original: (item) => (item.versions[0].original = 'x/../../victim'),
        path: (item) => (item.path = '../victim'),
      };
      for (const [field, change] of Object.entries(ANSWERS)) {
        for (const more of [[], ['--to', 'b.pdf']]) {
          test(`${field} ${more.join(' ')}: refused before anything is looked at`, async () => {
            const project = await withManual();
            await mkdir(path.dirname(path.dirname(cached(PDF))), { recursive: true });
            const victim = path.join(home.root, 'victim');
            await writeFile(victim, Buffer.alloc(PDF.length, 1));
            const [item] = catalog().items;
            change(item);
            const run = await failed(project, ['fetch', '--item', `~${item.id}`, ...more]);
            assert.match(run.stderr, new RegExp(`item of the media catalog that has no usable "${field}"`));
            assert.deepEqual(await readFile(victim), Buffer.alloc(PDF.length, 1));
            assert.deepEqual(await names(project), ['content']);
            assert.equal(downloads(), 0);
          });
        }
      }

      /** What becomes of each answer that speaks of the item: `taken`, or the code of its refusal. */
      async function answersOf(item) {
        const site = SITE;
        const caller = createRemoteCaller({ origin: api.origin, token: TOKEN });
        const file = { sha256: sha256Of(PDF), bytes: PDF.length, ext: 'fwdl', original: 'pdf' };
        const reads = {
          get: { site, item: `~${item.id}` },
          list: { site },
          resolve: { site, names: [`~${item.id}`], versions: true },
          createPlan: { site, files: [{ path: 'other', file }] },
          uses: { site, item: `~${item.id}` },
        };
        const said = {};
        for (const [name, input] of Object.entries(reads)) {
          said[name] = await caller.media[name](input).then(
            () => 'taken',
            (error) => error.coreError.code,
          );
        }
        const edit = { site, request: newRequestId(), item: `~${item.id}`, rev: item.rev, title: 'New' };
        const edited = await caller.media.edit(edit).catch((error) => error.coreError);
        return { ...said, edit: edited.code ?? 'taken' };
      }

      test('a translation map with the words of the contract as languages is no item, in no answer', async () => {
        await withManual();
        const [item] = catalog().items;
        item.alt = { current: 'Now', path: 'A road', sha256: 'x', ext: '../x', versions: 'y' };
        const answers = await answersOf(item);
        assert.deepEqual([...new Set(Object.values(answers))], ['taken'], JSON.stringify(answers));
      });

      test('an item is looked at in every answer that has one', async () => {
        await withManual();
        const [item] = catalog().items;
        item.path = '../victim';
        const wrong = 'SERVER_ANSWER_INVALID';
        const expected = { get: wrong, list: wrong, resolve: wrong, createPlan: wrong, uses: 'taken', edit: wrong };
        assert.deepEqual(await answersOf(item), expected);
      });

      test('an older version of an item is looked at too', async () => {
        await withManual();
        const [item] = catalog().items;
        item.versions.unshift({ ...item.versions[0], n: 0, sha256: '../x' });
        const { get, resolve } = await answersOf(item);
        assert.deepEqual([get, resolve], ['SERVER_ANSWER_INVALID', 'SERVER_ANSWER_INVALID']);
      });

      test('every command that hears of it refuses it, not `fetch` alone', async () => {
        const project = await withManual();
        const [item] = catalog().items;
        item.versions[0].sha256 = 'A'.repeat(64);
        for (const args of [['ls'], ['show', `~${item.id}`], ['export', 'copy']]) {
          assert.match((await failed(project, args)).stderr, /no usable "sha256"/, args[0]);
        }
      });
    });

    test('a damaged file of the cache is downloaded anew', async () => {
      const project = await withManual();
      await mkdir(path.dirname(cached(PDF)), { recursive: true });
      await writeFile(cached(PDF), Buffer.alloc(PDF.length, 1));
      await done(project, ['fetch', '--item', 'manuals/engine']);
      assert.deepEqual(await readFile(cached(PDF)), PDF);
      assert.deepEqual(await readFile(path.join(project.cwd, 'engine.pdf')), PDF);
    });

    test('--to goes nowhere but into the folder the command runs in, also by a link in the middle', async () => {
      const project = await withManual({ 'inside/sub/x': 'x' });
      const outside = await home.folder({ 'sub/x': 'x' });
      const at = (file) => path.join(project.cwd, file);
      await symlink(outside.cwd, at('out'));
      await symlink(at('inside'), at('in'));
      api.state.requests.length = 0;
      const CASES = [
        ['out/sub/b.pdf', /out\/sub is outside this folder/],
        ['../b.pdf', /\.\. is outside this folder/],
        [path.join(outside.cwd, 'b.pdf'), /is outside this folder/],
        ['no/b.pdf', /no does not exist/],
      ];
      for (const [to, message] of CASES) {
        assert.match((await failed(project, ['fetch', '--item', 'manuals/engine', '--to', to], 2)).stderr, message);
      }
      assert.deepEqual(api.state.requests, []);
      assert.deepEqual(await readdir(path.join(outside.cwd, 'sub')), ['x']);
      const run = await done(project, ['fetch', '--item', 'manuals/engine', '--to', 'in/sub/b.pdf', '--json']);
      assert.equal(run.json.file, 'inside/sub/b.pdf', 'told as where it is');
      assert.deepEqual(await readFile(at('inside/sub/b.pdf')), PDF);
    });

    test('other bytes than the catalog names leave nothing', async () => {
      const project = await withManual();
      api.state.originals.set(`${sha256Of(PDF)}.fwdl`, Buffer.alloc(PDF.length, 1));
      const run = await failed(project, ['fetch', '--item', 'manuals/engine']);
      assert.match(run.stderr, /sent other bytes than manuals\/engine has; nothing was kept/);
      assert.deepEqual(await names(project), ['content']);
      assert.deepEqual(await filesOfCache(), []);
    });

    test('a server that sends too many files already is asked again, by hash too', async () => {
      const project = await withManual({ 'content/a.mp3': MP3 });
      await done(project, ['add', 'content/a.mp3']);
      const heard = new Set();
      api.state.intercept = (request) => {
        const isDownload = /^GET .*(media\/items|\/[0-9a-f]{64}\.mp3)/.test(request);
        if (!isDownload || heard.has(request)) return undefined;
        heard.add(request);
        return refused(503, 'DOWNLOADS_BUSY', { retryAfter: 0 });
      };
      await done(project, ['fetch', '--item', 'manuals/engine']);
      await done(project, ['fetch']);
      assert.equal(heard.size, 2);
    });

    test('--item is of no folder', async () => {
      const project = await withManual();
      const run = await failed(project, ['fetch', 'content', '--item', 'manuals/engine'], 2);
      assert.match(run.stderr, /--item is of no folder/);
    });
  });
});

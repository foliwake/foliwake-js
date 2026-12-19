// The indexed file reader in a real browser (system Chrome through playwright-core), bundled by Vite as an app or a
// block's build would do it, on a page with a strict Content Security Policy.
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { build } from 'vite';

import { launchBrowser } from './helpers/browser.js';
import { DEPARTURES, timetableFile } from './helpers/indexed-file-fixtures.js';
import { MISBEHAVIOUR, startRangeServer, withServer } from './helpers/range-server.js';
import { SLICE_LIES, withSliceServer } from './helpers/slice-server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TIMEOUT = { timeout: 60_000 };
/**
 * What the minified reader may weigh with gzip; raise it only for a reason. Raised from 20 to 21 KiB on 2026-12-16,
 * when the reader learned public slices: from 20,092 to 21,467 bytes.
 */
const MAX_GZIP_BYTES = 21 * 1024;
const CSP = "default-src 'none'; script-src 'self'; connect-src 'self'";

let dist;
let server;
let browser;
let script;

async function builtPages() {
  const html = await readFile(path.join(dist, 'index.html'));
  const [name] = (await readdir(path.join(dist, 'assets'))).filter((file) => file.endsWith('.js'));
  script = await readFile(path.join(dist, 'assets', name), 'utf8');
  return new Map([
    ['/', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': CSP }, body: html }],
    ['/other-origins', { headers: { 'Content-Type': 'text/html' }, body: html }],
    ['/latest.fwix', { status: 302, headers: { Location: '/data.fwix' }, body: '' }],
    [`/assets/${name}`, { headers: { 'Content-Type': 'text/javascript' }, body: script }],
  ]);
}

before(async () => {
  dist = await mkdtemp(path.join(os.tmpdir(), 'foliwake-indexed-file-harness-'));
  const root = path.join(HERE, 'fixtures/indexed-file-harness');
  await build({ root, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true, modulePreload: false } });
  server = await startRangeServer(timetableFile(), await builtPages());
  browser = await launchBrowser();
}, TIMEOUT);

after(async () => {
  await browser?.close();
  await server?.close();
  if (dist) await rm(dist, { recursive: true, force: true });
}, TIMEOUT);

/** Runs `use` with the harness page; any page error or console error fails the test. */
async function withPage(use, { allowErrors = false, path: pagePath = '/', origin = server.origin } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  try {
    await page.goto(`${origin}${pagePath}`);
    await page.waitForFunction(() => window.reader !== undefined);
    await use(page);
    if (!allowErrors) assert.deepEqual(errors.filter((text) => !/favicon/.test(text)), []);
  } finally {
    await page.close();
  }
}

describe('the indexed file reader in Chrome', () => {
  test('the bundle has the reader only, and stays small', () => {
    assert.doesNotMatch(script, /data-foliwake-body|importmap|node:/, 'nothing of the page mounting, no Node module');
    const size = gzipSync(script).length;
    assert.ok(size <= MAX_GZIP_BYTES, `${script.length} bytes, ${size} with gzip`);
  });

  test('a block finds its file by name, looks up a record and reads pages under a strict CSP', TIMEOUT, async () => {
    server.requests.length = 0;
    await withPage(async (page) => {
      const links = await page.evaluate(() => window.reader.dataLinks());
      assert.deepEqual(links, [
        {
          name: 'departures "2026".fwix',
          title: 'Departures',
          kind: 'indexed',
          type: 'application/vnd.foliwake.fwix',
          url: server.url,
        },
        { name: null, title: '', kind: 'text', type: 'text/plain', url: `${server.origin}/media/notes.txt` },
      ]);
      const result = await page.evaluate(async (url) => {
        const file = await window.reader.openIndexedFile(url, { accept: ['timetable/1'] });
        const record = await file.get(['stop-2', 2, 600]);
        const first = await file.prefix(['stop-12', 1], { from: [540], limit: 5 });
        const second = await file.prefix(['stop-12', 1], { from: [540], after: first.next });
        const bytes = (value) => Array.from(value);
        return { record: bytes(record), rows: [...first.rows, ...second.rows].map(bytes), complete: second.complete };
      }, links[0].url);
      const payloads = (keep) => DEPARTURES.filter(({ parts }) => keep(...parts)).map((d) => [...d.payload]);
      assert.deepEqual([result.record], payloads((stop, day, time) => stop === 'stop-2' && day === 2 && time === 600));
      assert.deepEqual(result.rows, payloads((stop, day, time) => stop === 'stop-12' && day === 1 && time >= 540));
      assert.equal(result.complete, true);
    });
    assert.ok(server.requests.length > 1 && server.requests.every((range) => /^bytes=\d+-\d+$/.test(range)));
  });

  test('an abort and a server that ignores ranges look as documented', TIMEOUT, async () => {
    await withPage(async (page) => {
      const names = await page.evaluate(async (url) => {
        const failure = (call) => call.then(() => 'no error', (error) => [error.name, error.code]);
        const file = await window.reader.openIndexedFile(url);
        const controller = new AbortController();
        const aborted = failure(file.get(['Ω', 2, 600], { signal: controller.signal }));
        controller.abort();
        return [await aborted, await failure(file.get(['Ω']))];
      }, server.url);
      assert.deepEqual(names[0][0], 'AbortError');
      assert.deepEqual(names[1], ['IndexedFileError', 'INVALID_ARGUMENT']);
      server.misbehaviour = MISBEHAVIOUR.ignoresRange;
      const code = await page.evaluate(
        (url) => window.reader.openIndexedFile(url).then(() => null, (error) => error.code),
        server.url,
      );
      server.misbehaviour = null;
      assert.equal(code, 'RANGE_NOT_SUPPORTED');
    });
  });

  test('the address is fixed at the opening: a redirect before it, no new base after it', TIMEOUT, async () => {
    const last = ['Ω', 4_294_967_295, 1140];
    await withPage(async (page) => {
      const found = await page.evaluate(async (key) => {
        window.file = await window.reader.openIndexedFile('latest.fwix');
        document.head.append(Object.assign(document.createElement('base'), { href: '/elsewhere/' }));
        history.pushState(null, '', '/deep/er/');
        return (await window.file.get(key)).length;
      }, last);
      assert.equal(found, 800);
      server.misbehaviour = MISBEHAVIOUR.redirects;
      const failure = await page.evaluate(
        () => window.file.get(['stop-2', 2, 600]).catch(({ code, status }) => [code, status]),
      );
      server.misbehaviour = null;
      assert.deepEqual(failure, ['HTTP', null]);
    });
  });

  test('another origin: it must expose Content-Range; an exposed ETag shows a change', TIMEOUT, async () => {
    const openFrom = (page, url) =>
      page.evaluate(
        (address) =>
          window.reader.openIndexedFile(address).then(
            async (file) => [...(await file.get(['stop-2', 2, 600]))].length,
            (error) => [error.code, error.status],
          ),
        url,
      );
    const cors = { 'Access-Control-Allow-Origin': '*' };
    await withServer(timetableFile(), async (other) => {
      await withPage(async (page) => {
        assert.deepEqual(await openFrom(page, other.url), ['HTTP', null], 'without CORS there is no answer');
        other.extraHeaders = cors;
        assert.deepEqual(await openFrom(page, other.url), ['RANGE_NOT_SUPPORTED', null]);
        other.extraHeaders = { ...cors, 'Access-Control-Expose-Headers': 'Content-Range, Content-Encoding, ETag' };
        assert.equal(await openFrom(page, other.url), 800);
        other.etag = '"one"';
        await page.evaluate(async (url) => (window.file = await window.reader.openIndexedFile(url)) && null, other.url);
        other.etag = '"two"';
        const code = await page.evaluate(() => window.file.get(['stop-2', 2, 600]).catch((error) => error.code));
        assert.equal(code, 'FILE_CHANGED');
        assert.ok(other.requests.every((range) => range !== null), 'no preflight, no plain GET');
      }, { allowErrors: true, path: '/other-origins' });
    });
  });
});

describe('slices in Chrome', () => {
  const KEY = ['stop-2', 2, 600];
  const PAYLOAD = [...DEPARTURES.find(({ parts }) => parts.join() === KEY.join()).payload];

  /** Opens the file in the page and looks one record up; says what the server was asked meanwhile. */
  async function lookup(page, slices) {
    slices.requests.length = 0;
    const result = await page.evaluate(async ([url, key]) => {
      const file = await window.reader.openIndexedFile(url);
      const record = Array.from(await file.get(key));
      return { record, transport: file.stats.transport, fallback: file.stats.fallback };
    }, [slices.url, KEY]);
    assert.deepEqual(result.record, PAYLOAD);
    const kinds = slices.requests.map(({ kind, isReload }) => (isReload ? 'reload' : kind));
    return { kinds, transport: result.transport, fallback: result.fallback };
  }

  async function reload(page) {
    await page.reload();
    await page.waitForFunction(() => window.reader !== undefined);
  }

  /** Runs `use` with the harness page, served by a server with slices. */
  async function withSlices(use) {
    await withSliceServer(timetableFile(), async (slices) => {
      await withPage((page) => use(page, slices), { origin: slices.origin });
    }, await builtPages());
  }

  test('a lookup repeated after a reload of the page asks for no slice', TIMEOUT, async () => {
    await withSlices(async (page, slices) => {
      const first = await lookup(page, slices);
      assert.deepEqual([...new Set(first.kinds)], ['range', 'slice']);
      assert.deepEqual([first.transport, first.fallback], ['slices', null]);
      await reload(page);
      assert.deepEqual((await lookup(page, slices)).kinds, ['range'], 'the opening only');
    });
  });

  test('a damaged copy in the browser is replaced once', TIMEOUT, async () => {
    await withSlices(async (page, slices) => {
      const [, damage] = SLICE_LIES.damaged;
      slices.lie = (answer, n, { isReload }) => (isReload ? answer : damage(answer));
      const first = await lookup(page, slices);
      assert.deepEqual([first.transport, first.fallback], ['ranges', 'damaged']);
      const asked = first.kinds.filter((kind) => kind === 'slice').length;
      await slices.idle(1 + 2 * asked + 1);
      assert.equal(slices.requests.filter(({ isReload }) => isReload).length, asked);
      await reload(page);
      assert.deepEqual(await lookup(page, slices), { kinds: ['range'], transport: 'slices', fallback: null });
    });
  });

  test('a redirect on a slice is not followed', TIMEOUT, async () => {
    await withSlices(async (page, slices) => {
      [, slices.lie] = SLICE_LIES.redirected;
      const { kinds, fallback } = await lookup(page, slices);
      assert.equal(fallback, 'status');
      assert.equal(kinds.filter((kind) => kind === 'range').length, 2, 'the opening and the block');
    });
  });
});

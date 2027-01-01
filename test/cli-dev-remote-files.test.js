// The linked files of a deployed site in `foliwake dev --remote` of @foliwake/cli (src/dev/remote-files.ts): over a
// site on this computer that answers ranges as an origin does, then over sites that answer something else than the
// file (fake fetch).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { after, afterEach, before, describe, test } from 'node:test';

import { createRemoteDevServer } from '../packages/cli/dist/dev/remote-dev.js';
import { askedOf } from '../packages/cli/dist/dev/remote-files.js';
import { classifyRemoteRoute } from '../packages/cli/dist/dev/remote-routes.js';

import { startStubOrigin } from './helpers/stub-origin.js';

const T = { timeout: 60_000 };
const HASH = '0123456789abcdef'.repeat(4);
const ETAG = `"${HASH}"`;
const REFUSAL = 'This file is sent in parts only: ask for one range with both ends, at most 2097152 bytes.\n';

const originOf = (server) => `http://127.0.0.1:${server.address().port}`;

const servers = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** `dev --remote` over `origin`; `log`: what its terminal says. */
async function start(origin, options = {}) {
  const log = [];
  const target = { channel: 'live', origin, auth: null, from: 'test' };
  const say = (text) => log.push(text);
  const server = createRemoteDevServer({ cwd: os.tmpdir(), target, authorization: null, log: say, ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { log, server, get: (at, init) => fetch(`${originOf(server)}${at}`, init) };
}

test('which addresses are files of the site', () => {
  for (const ext of ['mp3', 'mp4', 'csv', 'json', 'txt', 'geojson', 'fwix', 'zip', 'fwdl']) {
    const path = `/media/${HASH}.${ext}`;
    assert.deepEqual(classifyRemoteRoute(path), { kind: 'file', path });
    assert.deepEqual(classifyRemoteRoute(`/news/_fw${path}`), { kind: 'file', path });
  }
  assert.deepEqual(classifyRemoteRoute(`/_fw/media/${HASH}.png`), { kind: 'media', path: `/media/${HASH}.png` });
  for (const name of [`${HASH}.FWDL`, `${HASH}.html`, `${HASH}.pdf`, `${HASH}.mp3/`, `${HASH}.fwix/slice/16k/0.bin`]) {
    assert.deepEqual(classifyRemoteRoute(`/media/${name}`), { kind: 'not-found' }, name);
  }
  const page = `/news/media/${HASH}.mp3`;
  assert.deepEqual(classifyRemoteRoute(page), { kind: 'page', path: page }, 'no asset prefix');
});

test('what of a request is told to the site: one range and an ETag, each in its one form', () => {
  const identity = { 'Accept-Encoding': 'identity' };
  const told = (headers, method = 'GET') => askedOf({ method, headers }).headers;
  assert.deepEqual(told({ cookie: 'a=b', authorization: 'Basic x', referer: 'x' }), identity);
  const sure = { range: 'bytes=0-', 'if-range': ETAG };
  assert.deepEqual(told(sure), { ...identity, Range: 'bytes=0-', 'If-Range': ETAG });
  assert.deepEqual(told({ range: 'bytes=0-', 'if-range': 'Mon, 1 Jan 2024' }), identity);
  assert.deepEqual(told({ 'if-none-match': ETAG }), { ...identity, 'If-None-Match': ETAG });
  const far = '9'.repeat(30);
  assert.deepEqual(told({ range: `Bytes=${far}-` }), { ...identity, Range: `bytes=${far}-` });
  assert.deepEqual(told({ range: 'bytes=-007' }), { ...identity, Range: 'bytes=-7' });
  assert.deepEqual(told({ range: 'bytes=0-1' }, 'HEAD'), identity, 'a HEAD has no range');
  for (const range of ['bytes=0-1,4-5', 'items=0-1', 'bytes=-', 'bytes=a-b', 'bytes=5-1']) {
    assert.deepEqual(told({ range }), identity, range);
  }
});

/** The span that the range of a request means, and the status it is answered with. */
function spanOf(range, size) {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(range ?? '') ?? [];
  if (first === undefined) return { status: 200, start: 0, end: size - 1 };
  const start = first === '' ? Math.max(size - Number(last), 0) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return { status: start >= size ? 416 : 206, start, end };
}

/** Sends `bytes` as an origin does. `partsOnly`: one range with both ends, and no cache keeps it. */
const fileRoute =
  (bytes, etag, type, { partsOnly = false } = {}) =>
  (req, res) => {
    const { range } = req.headers;
    const caching = partsOnly ? 'no-store' : 'public, max-age=31536000, immutable';
    const headers = { ETag: etag, 'Accept-Ranges': 'bytes', 'Cache-Control': caching, 'Content-Type': type };
    if (partsOnly && req.method === 'GET' && !/^bytes=\d+-\d+$/.test(range ?? '')) {
      return res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end(REFUSAL);
    }
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, { ETag: etag }).end();
    const { status, start, end } = spanOf(range, bytes.length);
    if (status === 416) return res.writeHead(416, { 'Content-Range': `bytes */${bytes.length}` }).end();
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${bytes.length}`;
    res.writeHead(status, { ...headers, 'Content-Length': end - start + 1 });
    res.end(req.method === 'HEAD' ? undefined : bytes.subarray(start, end + 1));
  };

describe('over a site', T, () => {
  const MP3 = Buffer.from(Array.from({ length: 400 }, (_, at) => at % 251));
  const DOWNLOAD = Buffer.from('<script>a file that nobody checked</script>');
  /** Over what is kept in memory of an image, and over the size of an indexed file that is sent whole. */
  const LARGE = Buffer.alloc(33 * 1024 * 1024, 5);
  const etagOf = (bytes) => `"${createHash('sha256').update(bytes).digest('hex')}"`;
  const pathOf = (bytes, ext) => `/media/${etagOf(bytes).slice(1, -1)}.${ext}`;
  let site;
  before(async () => {
    const route = (bytes, ext, type, more) => [pathOf(bytes, ext), fileRoute(bytes, etagOf(bytes), type, more)];
    site = await startStubOrigin(
      Object.fromEntries([
        route(MP3, 'mp3', 'audio/mpeg'),
        route(LARGE, 'mp3', 'audio/mpeg'),
        route(LARGE, 'mp4', 'video/mp4'),
        route(LARGE, 'fwix', 'application/vnd.foliwake.fwix', { partsOnly: true }),
        route(MP3, 'png', 'image/png'),
        route(LARGE, 'png', 'image/png'),
        route(DOWNLOAD, 'fwdl', 'application/octet-stream'),
        route(DOWNLOAD, 'zip', 'application/zip'),
      ]),
    );
  });
  after(() => site?.close());

  test('a recording: whole, by range, for its headers, unchanged, and beyond its end', async () => {
    const { get } = await start(site.origin);
    const at = pathOf(MP3, 'mp3');
    const whole = await get(at);
    assert.equal(whole.status, 200);
    const EXPECTED = {
      'content-type': 'audio/mpeg',
      'accept-ranges': 'bytes',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=300',
      'content-length': String(MP3.length),
      etag: etagOf(MP3),
    };
    for (const [name, value] of Object.entries(EXPECTED)) assert.equal(whole.headers.get(name), value, name);
    assert.ok(Buffer.from(await whole.arrayBuffer()).equals(MP3));

    const part = await get(at, { headers: { Range: 'bytes=100-199', 'If-Range': etagOf(MP3) } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 100-199/${MP3.length}`);
    assert.ok(Buffer.from(await part.arrayBuffer()).equals(MP3.subarray(100, 200)));
    const last = await get(at, { headers: { Range: 'bytes=-7' } });
    assert.ok(Buffer.from(await last.arrayBuffer()).equals(MP3.subarray(-7)));

    const head = await get(at, { method: 'HEAD' });
    assert.deepEqual([head.status, head.headers.get('content-length')], [200, String(MP3.length)]);
    assert.equal(site.requests.at(-1).method, 'HEAD', 'the site is not asked for the bytes');
    assert.equal((await get(at, { headers: { 'If-None-Match': etagOf(MP3) } })).status, 304);
    const beyond = await get(at, { headers: { Range: `bytes=${MP3.length}-` } });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get('content-range'), `bytes */${MP3.length}`);
    assert.equal(beyond.headers.get('cache-control'), 'no-store');
  });

  test('a recording larger than any image, whole', async () => {
    const { get } = await start(site.origin);
    const answer = await get(pathOf(LARGE, 'mp3'));
    assert.equal(answer.status, 200);
    assert.ok(Buffer.from(await answer.arrayBuffer()).equals(LARGE));
  });

  test('a video, by the ranges a player asks for: the start, the end and the middle', async () => {
    const { get } = await start(site.origin);
    const at = pathOf(LARGE, 'mp4');
    const size = LARGE.length;
    for (const [range, first, last] of [
      ['bytes=0-1', 0, 1],
      [`bytes=${size - 100}-`, size - 100, size - 1],
      ['bytes=5000000-9000000', 5_000_000, 9_000_000],
    ]) {
      const part = await get(at, { headers: { Range: range } });
      assert.deepEqual([part.status, part.headers.get('content-type')], [206, 'video/mp4']);
      assert.equal(part.headers.get('content-range'), `bytes ${first}-${last}/${size}`);
      assert.equal(part.headers.get('content-disposition'), null, 'it is played, not downloaded');
      assert.equal((await part.arrayBuffer()).byteLength, last - first + 1);
    }
  });

  test('a picture is sent whole, whatever range is asked for, and refused above its limit', async () => {
    const { get } = await start(site.origin);
    const answer = await get(pathOf(MP3, 'png'), { headers: { Range: 'bytes=0-9' } });
    assert.deepEqual([answer.status, answer.headers.get('content-length')], [200, String(MP3.length)]);
    const large = await get(pathOf(LARGE, 'png'));
    assert.deepEqual([large.status, await large.text()], [502, 'Media file too large.\n']);
  });

  test('a file that is only downloaded has the whole policy in every answer', async () => {
    const { get } = await start(site.origin);
    const POLICY = {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cross-origin-resource-policy': 'same-origin',
    };
    const requests = [
      [200, {}],
      [200, { method: 'HEAD' }],
      [206, { headers: { Range: 'bytes=0-3' } }],
      [304, { headers: { 'If-None-Match': etagOf(DOWNLOAD) } }],
      [416, { headers: { Range: 'bytes=9999-' } }],
    ];
    for (const [status, init] of requests) {
      const answer = await get(pathOf(DOWNLOAD, 'fwdl'), init);
      assert.equal(answer.status, status);
      for (const [name, value] of Object.entries(POLICY)) assert.equal(answer.headers.get(name), value, `${status}`);
      await answer.arrayBuffer();
    }
    const companion = await get(pathOf(DOWNLOAD, 'zip'));
    assert.equal(companion.headers.get('content-disposition'), 'attachment');
    assert.equal(companion.headers.get('content-type'), 'application/zip');
  });

  test('a large indexed file: its parts, and the refusal of the site for the whole, which is no sign-in', async () => {
    const { get, log } = await start(site.origin);
    const at = pathOf(LARGE, 'fwix');
    const part = await get(at, { headers: { Range: 'bytes=0-9' } });
    assert.deepEqual([part.status, part.headers.get('cache-control')], [206, 'no-store']);
    const whole = await get(at);
    assert.equal(whole.status, 403);
    assert.equal(await whole.text(), REFUSAL);
    assert.deepEqual(log, []);
  });

  test('a file the site does not have', async () => {
    const { get } = await start(site.origin);
    const missing = await get(`/media/${HASH}.mp3`);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /Not found on live/);
  });
});

describe('a site that answers something else', T, () => {
  const AT = `/media/${HASH}.mp3`;
  const answering = (respond) => start('https://site.example.test', { fetch: async (url, init) => respond(init) });

  test('its own headers do not come through: only what is said of the bytes', async () => {
    const own = { 'Set-Cookie': 'a=b', 'Content-Disposition': 'inline', ETag: '"x"', 'Content-Type': 'audio/mpeg' };
    const { get } = await answering(() => new Response('bytes', { headers: own }));
    const { headers } = await get(AT);
    for (const name of ['set-cookie', 'content-disposition', 'etag']) assert.equal(headers.get(name), null, name);
  });

  test('the sign-in goes to the site, and nothing else of the browser does', async () => {
    let sent;
    const respond = async (url, init) => {
      sent = init.headers;
      return new Response('bytes');
    };
    const { get } = await start('https://site.example.test', { fetch: respond, authorization: 'Basic abc' });
    await get(AT, { headers: { Cookie: 'a=b', Range: 'bytes=0-' } });
    const { Accept, Authorization, Range } = sent;
    assert.deepEqual([Accept, Authorization, Range], ['*/*', 'Basic abc', 'bytes=0-']);
    assert.equal(
      Object.keys(sent).some((name) => name.toLowerCase() === 'cookie'),
      false,
    );
  });

  const typed = (status, type) => () => new Response('no', { status, headers: { 'Content-Type': type } });
  const elsewhere = { status: 302, headers: { Location: 'https://other.example/x' } };
  const REFUSED = {
    'a page in the place of the file': [typed(200, 'text/html'), 502],
    'a refused sign-in': [() => new Response('no', { status: 401 }), 401],
    'a refusal that is not of the ranges': [typed(403, 'text/plain'), 403],
    'an error of the site': [() => new Response('no', { status: 500 }), 502],
    'no connection': [() => Promise.reject(new Error('no route to host')), 502],
    'a redirect to another site': [() => new Response(null, elsewhere), 502],
  };
  for (const [name, [respond, status]] of Object.entries(REFUSED)) {
    test(name, async () => {
      const { get } = await answering(respond);
      const answer = await get(AT);
      assert.equal(answer.status, status);
      assert.equal(answer.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(answer.headers.get('cache-control'), 'no-store');
    });
  }

  test('a redirect to another file of the site stays here', async () => {
    const Location = `/media/${'b'.repeat(64)}.mp3`;
    const { get } = await answering(() => new Response(null, { status: 302, headers: { Location } }));
    const answer = await get(AT, { redirect: 'manual' });
    assert.deepEqual([answer.status, answer.headers.get('location')], [302, Location]);
  });

  const TOTAL = 100;
  const LARGE = 9 * 1024 * 1024;
  const LONG = 2 * 1024 * 1024 + 1;
  const part = (range, bytes, more = {}) =>
    new Response(Buffer.alloc(bytes), { status: 206, headers: { 'Content-Range': range, ...more } });
  const whole = (headers) => new Response(Buffer.alloc(10), { headers });
  const beyond = { status: 416, headers: { 'Content-Range': `bytes */${TOTAL}` } };
  /** Extension, the range asked for, the answer of the site, and why it is not passed on. */
  const UNFIT = {
    'another span': ['mp3', 'bytes=0-9', () => part(`bytes 10-19/${TOTAL}`, 10), /not the range/],
    'a longer span': ['mp3', 'bytes=0-9', () => part(`bytes 0-19/${TOTAL}`, 20), /not the range/],
    'a span beyond its total': ['mp3', 'bytes=0-', () => part('bytes 0-99/50', 100), /not the range/],
    'a part nobody asked for': ['mp3', null, () => part(`bytes 0-9/${TOTAL}`, 10), /not the range/],
    'a part without its span': [
      'mp3',
      'bytes=0-9',
      () => new Response(Buffer.from('x'), { status: 206 }),
      /without saying which/,
    ],
    'a part that says it is the whole': [
      'mp3',
      'bytes=10-19',
      () => whole({ 'Content-Range': 'bytes 10-19/100' }),
      /named a part of the file in an answer with 200/,
    ],
    'a length that is no number': ['mp3', null, () => whole({ 'Content-Length': 'ten' }), /length that is no number/],
    'the ETag of another file': ['mp3', null, () => whole({ ETag: `"${'a'.repeat(64)}"` }), /the ETag of another file/],
    'another length than its span': [
      'mp3',
      'bytes=0-9',
      () => part(`bytes 0-9/${TOTAL}`, 5, { 'Content-Length': '5' }),
      /5 bytes as a part of 10/,
    ],
    'a 416 for a range the file has': [
      'mp3',
      'bytes=0-9',
      () => new Response(null, beyond),
      /refused a range that the file has/,
    ],
    'not modified, to nobody who asked': ['mp3', null, () => new Response(null, { status: 304 }), /not modified/],
    'a large indexed file whole': ['fwix', null, () => whole({ 'Content-Length': String(LARGE) }), /in parts only/],
    'an indexed file of no size': ['fwix', null, () => whole({}), /did not say the size/],
    'a large indexed file by an open range': [
      'fwix',
      'bytes=0-',
      () => part(`bytes 0-${LARGE - 1}/${LARGE}`, 1),
      /in parts only/,
    ],
    'a part of a large indexed file that is too long': [
      'fwix',
      `bytes=0-${LONG - 1}`,
      () => part(`bytes 0-${LONG - 1}/${LARGE}`, 1),
      /in parts only/,
    ],
  };
  for (const [name, [ext, range, respond, why]] of Object.entries(UNFIT)) {
    test(`${name}: 502 with the reason, and no byte of it`, async () => {
      const { get, log } = await answering(respond);
      const answer = await get(`/media/${HASH}.${ext}`, range === null ? {} : { headers: { Range: range } });
      assert.equal(answer.status, 502);
      assert.match(await answer.text(), why);
      assert.equal(log.length, 1);
      assert.match(log[0], why);
    });
  }

  const OTHER = `"${'a'.repeat(64)}"`;
  const ABOUT_ANOTHER = {
    'a part, to an If-Range of another version': [
      { Range: 'bytes=0-9', 'If-Range': OTHER },
      () => part(`bytes 0-9/${TOTAL}`, 10),
    ],
    'not modified, of another version': [{ 'If-None-Match': OTHER }, () => new Response(null, { status: 304 })],
  };
  for (const [name, [headers, respond]] of Object.entries(ABOUT_ANOTHER)) {
    test(`${name}: 502`, async () => {
      const { get } = await answering(respond);
      const answer = await get(AT, { headers });
      assert.equal(answer.status, 502);
      assert.match(await answer.text(), /another version/);
    });
  }

  test('a small indexed file whole, and a range that the site answers with the whole file, are passed on', async () => {
    const { get } = await answering(() => new Response(Buffer.from('bytes'), { headers: { 'Content-Length': '5' } }));
    assert.equal(await (await get(`/media/${HASH}.fwix`)).text(), 'bytes');
    const answer = await get(AT, { headers: { Range: 'bytes=0-1' } });
    assert.deepEqual([answer.status, await answer.text()], [200, 'bytes']);
  });

  for (const [name, sent] of Object.entries({ fewer: 'four', more: 'far more' })) {
    test(`${name} bytes than the site said: the answer does not end as a whole one`, async () => {
      const { get, log } = await answering(
        () => new Response(Buffer.from(sent), { headers: { 'Content-Length': '5' } }),
      );
      await assert.rejects(get(AT).then((answer) => answer.arrayBuffer()));
      assert.match(log.at(-1), new RegExp(`was cut off: it sent ${name} bytes than it said`));
    });
  }

  /** A body of three pieces, `every` ms apart; the last one never comes when `stalls`. */
  const slowBody = (every, stalls, init) => {
    let sent = 0;
    const pull = async (controller) => {
      if (sent === 2 && stalls) return new Promise((_, reject) => init.signal.addEventListener('abort', reject));
      await new Promise((resolve) => setTimeout(resolve, every));
      sent += 1;
      controller.enqueue(new TextEncoder().encode('piece'));
      if (sent === 3) controller.close();
    };
    return new Response(new ReadableStream({ pull }, { highWaterMark: 0 }), { headers: { 'Content-Length': '15' } });
  };

  test('a file may take longer than the time limit, as long as something comes', async () => {
    const options = { timeoutMs: 400, fetch: async (url, init) => slowBody(250, false, init) };
    const { get } = await start('https://site.example.test', options);
    assert.equal(await (await get(AT)).text(), 'piecepiecepiece');
  });

  test('a file that stops coming is cut off, and the terminal says so', async () => {
    const options = { timeoutMs: 200, fetch: async (url, init) => slowBody(1, true, init) };
    const { get, log } = await start('https://site.example.test', options);
    const answer = await get(AT);
    assert.equal(answer.status, 200);
    await assert.rejects(answer.arrayBuffer());
    assert.equal(log.length, 1);
    assert.match(log[0], /was cut off: no answer within the time limit/);
  });

  test('a browser that leaves ends the request to the site, and nothing is said', async () => {
    let signal;
    const { server, log } = await answering((init) => {
      signal = init.signal;
      return slowBody(1, true, init);
    });
    const request = http.get(`${originOf(server)}${AT}`, (response) => response.once('data', () => request.destroy()));
    request.on('error', () => {});
    for (let i = 0; i < 300 && !signal?.aborted; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(signal.aborted, true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(log, []);
  });

  test('a slow reader holds the site back: the file is not collected in memory', async () => {
    let produced = 0;
    const piece = new Uint8Array(1024 * 1024);
    const pull = (controller) => {
      produced += 1;
      controller.enqueue(piece);
    };
    const { server } = await answering(() => new Response(new ReadableStream({ pull }, { highWaterMark: 0 })));
    const paused = new Promise((resolve, reject) => {
      const request = http.get(`${originOf(server)}${AT}`, (response) => resolve({ request, response }));
      request.on('error', reject);
    });
    const { request, response } = await paused;
    response.pause();
    request.on('error', () => {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = produced;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(produced, before, 'nothing more is asked for');
    assert.ok(produced < 50, `${produced} MiB for a reader that reads nothing`);
    request.destroy();
  });
});

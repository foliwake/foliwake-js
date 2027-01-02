// @foliwake/server/full-page: a fresh grant for each request, and the full page or an error, never the public page
// in its place. The site is a stub that checks grants with the public key (test/helpers/grant-origin.js).
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { decodeJwt, decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import { build } from 'vite';
import { FoliwakeConfigError, parseFoliwakeConfig } from '@foliwake/server/config';
import { FoliwakeGrantError, FoliwakePageError, createFullPageReader } from '@foliwake/server/full-page';
import { createOriginClient } from '@foliwake/server/origin';
import { preparePage, readEnvelope } from '@foliwake/server/page';
import { FULL, OPEN, PLAIN, PUBLIC, RESULT, RIGHT, startGrantOrigin } from './helpers/grant-origin.js';
import { ISSUER, KID, SITE, current, previous, stranger } from './helpers/service-token-fixture.js';

const KEY_ENV = 'CLUB_READER_KEY';
const PAGE = '/lessons/a';
const GRANTED = { ...PLAIN, [RESULT]: 'full' };
const envOf = (jwk) => ({ [KEY_ENV]: JSON.stringify(jwk) });
const grantOf = (request) => request.headers['x-foliwake-grant'];

/** Answers with `headers` and a part of the body, then ends the connection before the rest. */
const cutShort = (headers) => (_req, res) => {
  res.writeHead(200, { ...GRANTED, ...headers });
  res.write(FULL.slice(0, 20));
  setTimeout(() => res.destroy(), 20);
};

/** Answers the head and a part of the body, and then nothing more. */
const stalled = (_req, res) => {
  res.writeHead(200, GRANTED);
  res.write(FULL.slice(0, 20));
};

const ANSWERS = {
  'no-header': { headers: PLAIN, body: PUBLIC },
  'unknown-word': { headers: { ...PLAIN, [RESULT]: 'public' }, body: PUBLIC },
  'two-words': { headers: { ...PLAIN, [RESULT]: 'full, full' }, body: PUBLIC },
  'refusal-with-200': { headers: { ...PLAIN, [RESULT]: 'refused' }, body: PUBLIC },
  'proxy-page': { headers: { 'content-type': 'text/html' }, body: '<h1>Sign in</h1>' },
  'other-site': { headers: { ...GRANTED, 'x-foliwake-site': 'other' }, body: FULL },
  'this-site': { headers: { ...GRANTED, 'x-foliwake-site': SITE }, body: FULL },
  empty: { headers: GRANTED, body: ' \n' },
  'proxy-403': { status: 403, headers: { 'content-type': 'text/html' }, body: '<h1>No</h1>' },
  'proxy-401': { status: 401, headers: { 'www-authenticate': 'Basic' } },
  redirect: { status: 302, headers: { ...GRANTED, location: '/lessons/open.plain.html' } },
  'not-modified': { status: 304, headers: GRANTED },
  busy: { status: 503, headers: { 'retry-after': '30' } },
  'too-many': { status: 429, headers: {} },
  'no-code': { headers: { 'content-type': 'text/html', [RESULT]: 'full' }, body: FULL },
  'not-html': { headers: { ...GRANTED, 'content-type': 'application/json' }, body: '{}' },
  script: { headers: GRANTED, body: '<script>1</script>' },
  huge: { headers: GRANTED, body: 'a'.repeat(2 * 1024 * 1024 + 1) },
  'cut-length': cutShort({ 'content-length': String(FULL.length) }),
  'cut-chunked': cutShort({}),
  stalled,
  silent: () => {},
};

let site;
let config;
before(async () => {
  const routes = Object.entries(ANSWERS).map(([name, route]) => [`/lessons/${name}.plain.html`, route]);
  site = await startGrantOrigin(Object.fromEntries(routes));
  config = configOf(site.origin);
});
after(() => site?.close());

function configOf(url, live = {}, pages = ['/', '/lessons/**']) {
  return parseFoliwakeConfig(JSON.stringify({ version: 2, site: SITE, live: { url, ...live }, app: { pages } }));
}

/** A reader of the stub site. `client`: options of the origin client; the rest are options of the reader. */
function readerOf({ client = {}, env = envOf(current.privateJwk), config: own = config, ...options } = {}) {
  const origin = createOriginClient(own, { SITE_PASSWORD: 'pw', ...env }, client);
  const named = { right: RIGHT, issuer: ISSUER, kid: KID, privateKeyEnv: KEY_ENV };
  return createFullPageReader(own, origin, { ...named, env, ...options });
}

/** The error of a read, checked to hold neither the key nor a grant, whatever is printed of it. */
async function errorOf(promise, jwk = current.privateJwk) {
  const error = await promise.then(
    () => assert.fail('the read must fail'),
    (reason) => reason,
  );
  const printed = inspect(error, { depth: 10, showHidden: true });
  assert.ok(!printed.includes(jwk.d), 'the private key is not in the error');
  for (const request of site.requests) {
    if (grantOf(request)) assert.ok(!printed.includes(grantOf(request)), 'the grant is not in the error');
  }
  return error;
}

/** The code of a bundle with one module, `text`. */
async function bundle(text, { ssr = false } = {}) {
  const entry = '\0app';
  const app = {
    name: 'app',
    resolveId: (id) => (id === entry ? id : null),
    load: (id) => (id === entry ? text : null),
  };
  const root = path.dirname(fileURLToPath(import.meta.url));
  const output = {
    write: false,
    ssr,
    minify: false,
    rollupOptions: { input: entry, preserveEntrySignatures: 'strict' },
  };
  const options = { root, configFile: false, logLevel: 'silent', plugins: [app], ssr: { noExternal: true } };
  const { output: files } = await build({ ...options, build: output });
  return files.map(({ code }) => code ?? '').join('\n');
}

/** What an app decides by. */
const factsOf = ({ name, kind, status, retryable, reason }) => ({ name, kind, status, retryable, reason });
const pageError = (kind, status, more = {}) => ({
  name: 'FoliwakePageError',
  kind,
  status,
  retryable: false,
  reason: undefined,
  ...more,
});
const grantError = (reason) =>
  reason === 'not-full'
    ? pageError('invalid', 200, { name: 'FoliwakeGrantError', reason })
    : pageError('unauthorized', 403, { name: 'FoliwakeGrantError', reason });

describe('the full page', () => {
  test('the version for members, with the facts of the page; preparePage takes it as it is', async () => {
    const page = await readerOf().read(PAGE);
    assert.equal(page.version, 'full');
    assert.equal(page.html, FULL);
    const { version: _version, html: _html, ...facts } = page;
    const client = createOriginClient(config, {});
    const { html: publicHtml, ...publicFacts } = await readEnvelope(config, client, SITE, 'live', PAGE);
    assert.equal(publicHtml, PUBLIC);
    assert.deepEqual(facts, publicFacts);
    assert.equal(preparePage(config, page).html, FULL);
  });

  test('a page without closed blocks is a success with its own mark; / is /index.plain.html', async () => {
    for (const address of ['/lessons/open', '/']) {
      const page = await readerOf().read(address);
      assert.deepEqual([page.version, page.html, page.path], ['single', OPEN, address]);
    }
  });

  test('the request: no-store, GET, no redirect followed, the grant beside the password of the site', async () => {
    const sent = [];
    const fetch = (url, init) => {
      sent.push({ url, ...init });
      return globalThis.fetch(url, init);
    };
    const auth = { type: 'basic', username: 'app', passwordEnv: 'SITE_PASSWORD' };
    await readerOf({ client: { fetch }, config: configOf(site.origin, { auth }) }).read(PAGE);
    const [{ url, method, cache, redirect, headers }] = sent;
    assert.equal(url, `${site.origin}${PAGE}.plain.html`);
    assert.deepEqual([method, cache, redirect], ['GET', 'no-store', 'manual']);
    assert.deepEqual(Object.keys(headers).sort(), ['Accept', 'Authorization', 'X-Foliwake-Grant']);
    assert.equal(headers.Authorization, `Basic ${Buffer.from('app:pw').toString('base64')}`);
  });

  test('a server of several sites names this one', async () => {
    assert.equal((await readerOf().read('/lessons/this-site')).version, 'full');
  });

  test('beside a service token: two tokens of one key, and neither is the other', async () => {
    const auth = { type: 'service-token', issuer: ISSUER, kid: KID, privateKeyEnv: 'SITE_KEY' };
    const own = configOf(site.origin, { auth });
    const env = { ...envOf(current.privateJwk), SITE_KEY: JSON.stringify(current.privateJwk) };
    const before = site.requests.length;
    const reader = readerOf({ config: own, env });
    await Promise.all([reader.read(PAGE), reader.read('/lessons/open')]);
    const publicKey = await importJWK(current.publicJwk, 'ES256');
    for (const request of site.requests.slice(before)) {
      const token = request.headers.authorization.replace(/^Bearer /, '');
      const { payload: opens } = await jwtVerify(token, publicKey, { audience: `site:${SITE}` });
      const { payload: asks } = await jwtVerify(grantOf(request), publicKey, { audience: `reader:live:${SITE}` });
      assert.deepEqual([opens.path, asks.path], [request.path, request.path]);
      assert.deepEqual([opens.right, asks.right], [undefined, RIGHT]);
    }
  });

  test('the cacheable read refuses an answer to a grant, whatever its word', async () => {
    for (const word of ['full', 'single', 'refused', '']) {
      const fetch = async () => new Response(FULL, { headers: { ...PLAIN, [RESULT]: word } });
      const read = readEnvelope(config, createOriginClient(config, {}, { fetch }), SITE, 'live', PAGE);
      assert.deepEqual(factsOf(await errorOf(read)), pageError('invalid', 200), word);
    }
  });

  test('the cacheable read sends neither a grant nor a cache mode', async () => {
    const sent = [];
    const fetch = async (_url, init) => {
      sent.push(init);
      return new Response(PUBLIC, { headers: PLAIN });
    };
    await readEnvelope(config, createOriginClient(config, {}, { fetch }), SITE, 'live', PAGE);
    assert.equal('cache' in sent[0], false);
    assert.deepEqual(Object.keys(sent[0].headers), ['Accept']);
  });
});

describe('the grant', () => {
  test('its claims and its head: one page, one right, no person', async () => {
    const now = Date.parse('2027-01-02T10:00:00.900Z');
    await errorOf(readerOf({ now: () => now }).read(PAGE));
    const grant = grantOf(site.requests.at(-1));
    const seconds = Math.floor(now / 1000);
    assert.deepEqual(decodeProtectedHeader(grant), { alg: 'ES256', kid: KID, typ: 'JWT' });
    assert.deepEqual(decodeJwt(grant), {
      iss: ISSUER,
      aud: `reader:live:${SITE}`,
      path: `${PAGE}.plain.html`,
      right: RIGHT,
      iat: seconds - 5,
      exp: seconds + 60,
    });
  });

  test('one that the site would not read for its size is not sent', async () => {
    const before = site.requests.length;
    const long = '\u0001'.repeat(128); // six characters each in JSON
    const named = { issuer: long, kid: long };
    const env = envOf({ ...current.privateJwk, kid: long });
    const error = await errorOf(readerOf({ ...named, env }).read(PAGE));
    assert.ok(error instanceof FoliwakeConfigError);
    assert.match(error.message, /longer than 2048/);
    assert.equal((await errorOf(readerOf().read(`/lessons/${'a'.repeat(192)}`))).kind, 'not_found');
    assert.equal(site.requests.length, before);
    assert.equal((await errorOf(readerOf().read(`/lessons/${'a'.repeat(191)}`))).status, 404);
    assert.equal(site.requests.length, before + 1, '200 characters are a page path');
  });

  test('options changed after the reader was made change nothing', async () => {
    const options = { right: RIGHT, issuer: ISSUER, kid: KID, privateKeyEnv: KEY_ENV };
    const given = { ...options, env: envOf(current.privateJwk) };
    const reader = createFullPageReader(config, createOriginClient(config, {}), given);
    Object.assign(given, { right: 'gold.read', issuer: 'x', kid: 'y', privateKeyEnv: 'OTHER_KEY', env: {} });
    assert.equal((await reader.read(PAGE)).version, 'full');
  });

  test('every read signs and asks again, also many at once', async () => {
    const before = site.requests.length;
    const reader = readerOf();
    await reader.read(PAGE);
    const pages = await Promise.all(Array.from({ length: 20 }, () => reader.read(PAGE)));
    assert.ok(pages.every(({ version }) => version === 'full'));
    const grants = site.requests.slice(before).map(grantOf);
    assert.equal(grants.length, 21);
    assert.equal(new Set(grants).size, 21);
  });

  test("the app's clock may be 9 s ahead or 60 s behind", async () => {
    const shifted = (seconds) => readerOf({ now: () => Date.now() + seconds * 1000 });
    for (const seconds of [9, -60]) assert.equal((await shifted(seconds).read(PAGE)).version, 'full', String(seconds));
    for (const seconds of [15, -70]) {
      assert.equal((await errorOf(shifted(seconds).read(PAGE))).reason, 'refused', String(seconds));
    }
  });
});

describe('the private key', () => {
  test('it is read at each request and parsed once: a new value signs the next grant', async () => {
    const env = envOf(stranger.privateJwk);
    const reader = readerOf({ env });
    assert.equal((await errorOf(reader.read(PAGE), stranger.privateJwk)).reason, 'refused');
    env[KEY_ENV] = JSON.stringify(current.privateJwk);
    const { importKey } = crypto.subtle;
    let parsed = 0;
    crypto.subtle.importKey = function counted(...args) {
      parsed += 1;
      return importKey.apply(this, args);
    };
    try {
      for (let i = 0; i < 3; i += 1) assert.equal((await reader.read(PAGE)).version, 'full');
    } finally {
      crypto.subtle.importKey = importKey;
    }
    assert.equal(parsed, 1);
  });

  test('a missing or wrong key names the variable, never the value, and nothing is sent', async () => {
    const { privateJwk, publicJwk } = current;
    const cases = [
      [{}, /full-page reader needs an ES256 private key .* CLUB_READER_KEY .* not set/],
      [{ [KEY_ENV]: '' }, /not set/],
      [{ [KEY_ENV]: `{"d":"${privateJwk.d}",` }, /CLUB_READER_KEY .* is not valid JSON/],
      [envOf(publicJwk), /must be an ES256 private key/],
      [envOf({ ...privateJwk, crv: 'P-384' }), /must be an ES256 private key/],
      [envOf({ ...privateJwk, alg: 'RS256' }), /"alg" must be "ES256"/],
      [
        envOf({ ...privateJwk, kid: previous.privateJwk.kid }),
        /another "kid" than createFullPageReader names \("app-2026-11"\)/,
      ],
      [envOf({ ...privateJwk, kid: privateJwk.d }), /another "kid"/],
      [envOf({ ...privateJwk, x: 'AAAA' }), /could not be read/],
      [envOf({ ...privateJwk, key_ops: ['verify'] }), /could not be read/],
    ];
    const before = site.requests.length;
    for (const [env, pattern] of cases) {
      const error = await errorOf(readerOf({ env }).read(PAGE));
      assert.ok(error instanceof FoliwakeConfigError, error.message);
      assert.match(error.message, pattern);
    }
    assert.equal(site.requests.length, before);
  });

  test('wrong options are refused when the reader is made, without showing them', () => {
    const wrong = [
      { right: 'Club' },
      { right: 'club..read' },
      { right: ['club.read'] },
      { right: 'a'.repeat(65) },
      { issuer: '' },
      { kid: undefined },
      { privateKeyEnv: JSON.stringify(current.privateJwk) },
      { privateKeyEnv: 'NEXT_PUBLIC_READER_KEY' },
    ];
    for (const options of wrong) {
      assert.throws(
        () => readerOf(options),
        (error) => error instanceof FoliwakeConfigError && !error.message.includes(current.privateJwk.d),
        Object.keys(options)[0],
      );
    }
  });

  test('a bundle for browsers cannot be built with the module; one for a server can', async () => {
    const named =
      "import { createFullPageReader } from '@foliwake/server/full-page';\nexport default createFullPageReader;";
    await assert.rejects(bundle(named), /createFullPageReader.*is not exported/);
    const whole = await bundle("import * as reader from '@foliwake/server/full-page';\nexport default reader;");
    assert.match(whole, /import it on the server only/);
    assert.doesNotMatch(whole, /X-Foliwake-Grant/);
    assert.match(await bundle(named, { ssr: true }), /X-Foliwake-Grant/);
  });
});

describe('every other answer is an error that says what to do', () => {
  const failures = {
    'no-header': grantError('not-full'),
    'unknown-word': grantError('not-full'),
    'two-words': grantError('not-full'),
    'refusal-with-200': grantError('not-full'),
    'proxy-page': grantError('not-full'),
    'other-site': grantError('not-full'),
    empty: pageError('invalid', 200),
    'proxy-403': pageError('unauthorized', 403),
    'proxy-401': pageError('unauthorized', 401),
    redirect: pageError('origin', 302),
    'not-modified': pageError('origin', 304),
    busy: pageError('origin', 503, { retryable: true }),
    'too-many': pageError('origin', 429, { retryable: true }),
    'no-code': pageError('invalid', undefined),
    'not-html': pageError('invalid', undefined),
    script: pageError('invalid', undefined),
    huge: pageError('too_large', undefined),
    'cut-length': pageError('origin', undefined, { retryable: true }),
    'cut-chunked': pageError('origin', undefined, { retryable: true }),
    stalled: pageError('origin', undefined, { retryable: true }),
    silent: pageError('origin', undefined, { retryable: true }),
    missing: pageError('not_found', 404),
  };
  for (const [name, expected] of Object.entries(failures)) {
    test(name, async () => {
      const before = site.requests.length;
      const client = name === 'stalled' || name === 'silent' ? { timeoutMs: 300 } : {};
      const error = await errorOf(readerOf({ client }).read(`/lessons/${name}`));
      assert.ok(error instanceof FoliwakePageError);
      assert.equal(error instanceof FoliwakeGrantError, expected.reason !== undefined);
      assert.deepEqual(factsOf(error), expected);
      assert.equal(site.requests.length, before + 1, 'asked once, nothing followed or tried again');
    });
  }

  test('a refused grant and another right are told apart', async () => {
    const refused = await errorOf(readerOf({ env: envOf(stranger.privateJwk) }).read(PAGE), stranger.privateJwk);
    assert.deepEqual(factsOf(refused), grantError('refused'));
    assert.match(refused.message, /refused the grant for \/lessons\/a: .*"app-2026-11".*"my-app"/);
    const other = await errorOf(readerOf({ right: 'gold.read' }).read(PAGE));
    assert.deepEqual(factsOf(other), grantError('other-right'));
    assert.match(other.message, /closed by another right than "gold\.read"/);
  });

  test('a server that does not run is an error that may pass', async () => {
    const error = await errorOf(readerOf({ config: configOf('http://127.0.0.1:1') }).read(PAGE));
    assert.deepEqual(factsOf(error), pageError('origin', undefined, { retryable: true }));
  });

  test('a path outside app.pages, or none at all, is refused before anything is signed or sent', async () => {
    const before = site.requests.length;
    const reader = readerOf({ env: {} });
    assert.equal((await errorOf(reader.read('/drafts/x'))).kind, 'not_allowed');
    const alias = await errorOf(readerOf({ config: configOf(site.origin, {}, ['/**']) }).read('/index'));
    assert.deepEqual(
      [alias.kind, alias.message],
      ['not_allowed', '/index is another name of the root page: read "/".'],
    );
    for (const wrong of ['/lessons/../x', '/lessons/a?x=1', 'lessons/a', undefined]) {
      assert.equal((await errorOf(reader.read(wrong))).kind, 'not_found', String(wrong));
    }
    assert.equal(site.requests.length, before);
  });
});

#!/usr/bin/env node
// Runs the indexed file reader against a real Foliwake engine: `node tools/indexed-file-engine-check.mjs <engine
// checkout>`. The checkout must be built (its `dist/`) and have the `indexed` file kind. It is only read: the site,
// its store and its database live in temporary folders, and every server listens on a free local port.
//
// The site's code gets the reader, bundled as an author would do it, and a page that links an indexed file. System
// Chrome opens the page on the preview origin, on the live origin after a publish, and in the development server; the
// Content Security Policy each sends, if any, is printed. A larger file of the same page is read by slices, when the
// engine has them (tools/indexed-file-slices-check.mjs). Not part of `pnpm test`: the engine is another repository.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'vite';

import { launchBrowser } from '../test/helpers/browser.js';
import { checkSlices } from './indexed-file-slices-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEADLINE_MS = 120_000;
const RECORDS = 400;
/** Of 1,000 random bytes each: a file over the 8 MiB from which a live site sends it in parts only. */
const LARGE_RECORDS = 9_000;
const LINKS = '[Games](./data/games.fwix)\n\n[All](./data/large.fwix)\n';
const PAGE = `---\nid: games\npath: /games\ntitle: Games\n---\n\n# Games\n\n${LINKS}`;

async function bundledReader() {
  const entry = path.join(ROOT, 'test/fixtures/indexed-file-harness/block.js');
  const lib = { entry, formats: ['es'], fileName: 'reader' };
  const output = await build({ root: ROOT, configFile: false, logLevel: 'warn', build: { write: false, lib } });
  return [output].flat()[0].output[0].code;
}

async function engineOf(checkout) {
  const load = (file) => import(pathToFileURL(path.join(checkout, file)).href);
  return {
    ...(await load('test/publish/helpers.js')),
    ...(await load('test/files/indexed-helpers.js')),
    ...(await load('dist/store/index.js')),
    ...(await load('dist/server/server.js')),
    ...(await load('node_modules/@foliwake/origin/dist/server.js')),
  };
}

/** A site with the bundled reader in its code and one page that links an indexed file. */
async function makeSite(engine) {
  const site = await engine.makeWorkspace();
  await mkdir(path.join(site, 'content/data'), { recursive: true });
  await writeFile(path.join(site, 'content/data/games.fwix'), await engine.indexedFile({ records: RECORDS }));
  await writeFile(path.join(site, 'content/data/large.fwix'), await engine.indexedFile({ records: LARGE_RECORDS }));
  await writeFile(path.join(site, 'content/games.md'), PAGE);
  await writeFile(path.join(site, 'scripts/reader.js'), await bundledReader());
  await appendFile(path.join(site, 'scripts/components.js'), "\nimport './reader.js';\n");
  engine.commitCode(site, 'reader');
  return site;
}

async function listen(server, cleanups) {
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  if (!server.listening) await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function publishedSite(engine, site, cleanups) {
  const endpoint = pathToFileURL(path.join(site, 'storage')).href;
  const keys = { accessKeyId: 'x', secretAccessKey: 'x' };
  const store = engine.openStore({ endpoint, bucket: 'games', region: 'us-east-1', ...keys });
  cleanups.push(() => engine.closeLocalStores());
  await engine.ensureBucket(store);
  const publisher = await engine.open(site, store, { data: engine.INDEXED_DATA });
  cleanups.push(() => publisher.close());
  await publisher.init({});
  const previewed = await publisher.preview({ requestedBy: 'check' });
  assert.equal(previewed.state, 'done', JSON.stringify(previewed).slice(0, 500));
  const published = await publisher.publish({ pages: ['games'], requestedBy: 'check' });
  assert.equal(published.state, 'committed', JSON.stringify(published).slice(0, 500));
  const assetStreams = { head: (key) => store.head(key), open: (key, range) => store.getStream(key, { range }) };
  const origin = async (channel) =>
    listen(await engine.startOrigin({ port: 0, log() {}, store, site: 'test', channel, assetStreams }), cleanups);
  const startSliced = slicedOrigins(engine, { log() {}, store, site: 'test', channel: 'live', assetStreams });
  return { preview: await origin('preview'), live: await origin('live'), startSliced };
}

/** Starts live origins with or without slices, one after the other at one address. */
function slicedOrigins(engine, options) {
  let port = 0;
  return async (slices) => {
    const ending = [];
    const server = await engine.startOrigin({ ...options, port, ...(slices !== null && { slices }) });
    const url = await listen(server, ending);
    port = server.address().port;
    return { url, stop: () => ending.pop()?.() };
  };
}

async function largeFile(site) {
  const bytes = await readFile(path.join(site, 'content/data/large.fwix'));
  return { path: `/media/${createHash('sha256').update(bytes).digest('hex')}.fwix`, records: LARGE_RECORDS };
}

function devServer(engine, site, cleanups) {
  const contentRoot = path.join(site, 'content');
  return listen(engine.createDevServer({ cwd: site, contentRoot, data: engine.INDEXED_DATA, log() {} }), cleanups);
}

/** Opens the page in Chrome and checks what the site's script read, and how. */
async function checkPage(browser, name, origin) {
  const page = await browser.newPage();
  const ranges = [];
  page.on('request', async (request) => {
    if (request.url().endsWith('.fwix')) ranges.push((await request.allHeaders()).range ?? 'a plain GET');
  });
  try {
    const response = await page.goto(`${origin}/games`);
    await page.waitForFunction(() => document.documentElement.dataset.indexedFile, null, { timeout: 15_000 });
    const result = JSON.parse(await page.evaluate(() => document.documentElement.dataset.indexedFile));
    assert.equal(result.error, undefined, JSON.stringify(result));
    assert.deepEqual([result.link.name, result.link.kind], ['games.fwix', 'indexed']);
    assert.deepEqual([result.records, result.bytes, result.missing, result.rows], [RECORDS, 1000, null, 5]);
    assert.equal(result.earlier, 1000);
    assert.deepEqual(result.iterated, { count: RECORDS, foundAgain: RECORDS / 10, prefixed: 1000 });
    assert.equal(ranges[0], 'bytes=0-65535');
    assert.ok(ranges.length > 1 && ranges.every((range) => /^bytes=\d+-\d+$/.test(range)), ranges.join());
    const csp = response.headers()['content-security-policy'];
    console.log(`${name}: ok, ${result.stats.requests} requests, ${result.stats.bytes} bytes; CSP: ${csp ?? 'none'}`);
  } finally {
    await page.close();
  }
}

async function check(checkout, cleanups) {
  const engine = await engineOf(checkout);
  cleanups.push(() => engine.cleanupAll());
  const site = await makeSite(engine);
  const { preview, live, startSliced } = await publishedSite(engine, site, cleanups);
  const dev = await devServer(engine, site, cleanups);
  const browser = await launchBrowser();
  cleanups.push(() => browser.close());
  await checkPage(browser, 'preview', preview);
  await checkPage(browser, 'live', live);
  await checkPage(browser, 'dev', dev);
  await checkSlices(browser, startSliced, await largeFile(site));
}

async function main(checkout) {
  const cleanups = [];
  let timer;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no result after ${DEADLINE_MS} ms`)), DEADLINE_MS);
  });
  try {
    await Promise.race([check(checkout, cleanups), deadline]);
  } finally {
    clearTimeout(timer);
    for (const clean of cleanups.reverse()) await clean();
  }
}

if (!process.argv[2]) {
  console.error('usage: node tools/indexed-file-engine-check.mjs <engine checkout>');
  process.exit(2);
}
await main(path.resolve(process.argv[2]));

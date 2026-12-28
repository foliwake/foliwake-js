// Many tabs of one browser on `foliwake dev --remote --watch`. A browser opens at most six HTTP/1.1 connections to an
// origin, so a stream for each tab left the later ones without a connection to load anything. All tabs share one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { startRemoteDevServer } from '../packages/cli/dist/dev/remote-dev.js';
import { launchBrowser } from './helpers/browser.js';
import { startStubOrigin } from './helpers/stub-origin.js';

const TABS = 15;
const OVERLAY = '[data-foliwake-dev-overlay]';
const STYLES = 'styles/styles.css';
const SCRIPT = 'components/hero/hero.js';
const PAGE = '<!doctype html><html lang="en"><title>Home</title><body><main><h1>Hi</h1></main></body></html>';
const FILES = {
  'components/hero/hero.css': '.hero{}',
  [SCRIPT]: 'export default function hero() {}',
  'scripts/components.js': 'export {};',
  [STYLES]: 'body{}',
};
const isConnected = () => window.__foliwakeDevConnected === true;
const isLost = () => window.__foliwakeDevConnected === false;
const isNew = () => window.__foliwakeDevConnected === true && window.__seen === undefined;
const colourOf = (tab) => tab.evaluate(() => getComputedStyle(document.body).backgroundColor);

describe('dev --remote --watch with many tabs', { timeout: 120_000 }, () => {
  let site;
  let checkout;
  let server;
  let browser;
  let context;
  let tabs;

  const write = async (file, text) => {
    await mkdir(path.dirname(path.join(checkout, file)), { recursive: true });
    await writeFile(path.join(checkout, file), text);
  };
  const start = (port) => {
    const target = { channel: 'preview', origin: site.origin, auth: null, from: '--remote-url' };
    const liveReload = { debounceMs: 250, polling: true, codePollingIntervalMs: 100 };
    return startRemoteDevServer({ cwd: checkout, port, target, authorization: null, log: () => {}, liveReload });
  };
  async function stop() {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
    await server.stopped;
  }
  async function open(page) {
    const { port } = server.address();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load', timeout: 10_000 });
    await page.waitForFunction(isConnected, null, { timeout: 10_000 });
    return page;
  }
  const inAll = (work) => Promise.all(tabs.map(work));
  const mark = () => inAll((tab) => tab.evaluate(() => (window.__seen = true)));
  const allReloaded = () => inAll((tab) => tab.waitForFunction(isNew, null, { timeout: 20_000 }));

  before(async () => {
    site = await startStubOrigin({ '/': { headers: { 'Content-Type': 'text/html; charset=utf-8' }, body: PAGE } });
    checkout = await mkdtemp(path.join(os.tmpdir(), 'foliwake-dev-tabs-'));
    for (const [file, text] of Object.entries(FILES)) await write(file, text);
    server = await start(0);
    browser = await launchBrowser();
    context = await browser.newContext();
  });
  after(async () => {
    await browser?.close();
    if (server) await stop();
    await site?.close();
    if (checkout) await rm(checkout, { recursive: true, force: true });
  });

  test('a restart before the page followed the first server, with no edit ever sent: it reloads', async () => {
    const { port } = server.address();
    const page = await context.newPage();
    const held = new Promise((resolve) => page.route('**/_dev/reload.js', resolve, { times: 1 }));
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'commit' });
    const client = await held;
    await page.evaluate(() => (window.__seen = true));
    await stop();
    await write('styles/styles.css', 'body { background-color: rgb(3, 2, 1); }\n');
    server = await start(port);
    assert.equal(server.reload.generation(), 0);
    await client.continue();
    await page.waitForFunction(isNew, null, { timeout: 20_000 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(3, 2, 1)');
    await page.close();
  });

  test('the address of the worker changes with its content', async () => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const textOf = async (address) => (await fetch(`${origin}${address}`)).text();
    const [, address] = /new SharedWorker\('([^']+)'\)/.exec(await textOf('/_dev/reload.js'));
    const digest = createHash('sha256').update(await textOf(address));
    assert.equal(address, `/_dev/reload-worker.js?v=${digest.digest('hex').slice(0, 16)}`);
  });

  test('every tab loads, and all of them hold one stream', async () => {
    tabs = [];
    for (let n = 0; n < TABS; n += 1) tabs.push(await open(await context.newPage()));
    assert.equal(server.reload.clientCount(), 1);
  });

  test('an edit reloads all of them, also after the first tab is closed', async () => {
    await tabs.shift().close();
    await mark();
    await write(STYLES, 'body { background-color: rgb(1, 2, 3); }\n');
    await allReloaded();
    assert.deepEqual(new Set(await inAll(colourOf)), new Set(['rgb(1, 2, 3)']));
    assert.equal(server.reload.clientCount(), 1);
  });

  test('a broken file shows its problem in all of them, in a tab opened later too; the fix clears it', async () => {
    const problem = `${OVERLAY} li[data-file="${SCRIPT}"]`;
    await mark();
    await write(SCRIPT, 'export const broken = ;\n');
    await inAll((tab) => tab.waitForSelector(problem, { timeout: 20_000 }));
    const later = await open(await context.newPage());
    await later.waitForSelector(problem);
    tabs.push(later);
    await inAll((tab) => tab.waitForFunction(isConnected));
    await mark();
    await write(SCRIPT, FILES[SCRIPT]);
    await allReloaded();
    assert.deepEqual(new Set(await inAll((tab) => tab.locator(problem).count())), new Set([0]));
  });

  test('a restarted server is found again, and what changed meanwhile is shown', async () => {
    const { port } = server.address();
    await mark();
    await stop();
    await inAll((tab) => tab.waitForFunction(isLost, null, { timeout: 10_000 }));
    await write(STYLES, 'body { background-color: rgb(4, 5, 6); }\n');
    server = await start(port);
    await allReloaded();
    assert.deepEqual(new Set(await inAll(colourOf)), new Set(['rgb(4, 5, 6)']));
    assert.equal(server.reload.clientCount(), 1);
  });

  test('without shared workers a page follows a stream of its own', async () => {
    const page = await context.newPage();
    await page.addInitScript(() => delete window.SharedWorker);
    await open(page);
    assert.equal(server.reload.clientCount(), 2);
    await page.evaluate(() => (window.__seen = true));
    await write(STYLES, 'body { background-color: rgb(7, 8, 9); }\n');
    await page.waitForFunction(isNew, null, { timeout: 20_000 });
    assert.equal(await colourOf(page), 'rgb(7, 8, 9)');
    await page.close();
  });
});

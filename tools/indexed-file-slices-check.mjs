// The part of tools/indexed-file-engine-check.mjs about public slices: a real live origin offers them, the reader of
// this checkout uses them in Node and in Chrome, and falls back when the origin stops between two reads.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openIndexedFile } from '@foliwake/client/indexed-file';
import { build } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOKUPS = 10;

/** The reader as one classic script that leaves `reader` on the page. */
async function readerScript() {
  const entry = path.join(ROOT, 'packages/client/dist/indexed-file/index.js');
  const lib = { entry, formats: ['iife'], name: 'reader' };
  const output = await build({ configFile: false, logLevel: 'warn', build: { write: false, lib } });
  return `${[output].flat()[0].output[0].code};globalThis.reader = reader;`;
}

/** Keys from everywhere in the file, the last one included. */
const keysOf = (records) => Array.from({ length: LOOKUPS }, (_, i) => Math.floor(((i + 1) * records) / LOOKUPS) - 1);

/** Opens the file in the page once and looks these records up: the lengths of their payloads, and the stats. */
function lookUp(page, url, keys) {
  return page.evaluate(async ([address, ids]) => {
    globalThis.file ??= await globalThis.reader.openIndexedFile(address);
    const lengths = [];
    for (const id of ids) lengths.push((await globalThis.file.get([id])).length);
    return { lengths, transport: globalThis.file.stats.transport, fallback: globalThis.file.stats.fallback };
  }, [url, keys]);
}

/** Lists the answers for slices that came over the network and not from the browser's cache. */
async function watchSlices(page) {
  const fromNetwork = [];
  const session = await page.context().newCDPSession(page);
  await session.send('Network.enable');
  session.on('Network.responseReceived', ({ response }) => {
    if (response.url.includes('/slice/16k/') && !response.fromDiskCache) fromNetwork.push(response.status);
  });
  return fromNetwork;
}

async function checkNode(url, keys) {
  const [bySlices, byRanges] = [await openIndexedFile(url), await openIndexedFile(url, { slices: false })];
  for (const id of keys) assert.deepEqual(await bySlices.get([id]), await byRanges.get([id]));
  assert.deepEqual([bySlices.stats.transport, bySlices.stats.fallback], ['slices', null]);
  assert.equal(byRanges.stats.transport, 'ranges');
  return bySlices;
}

/**
 * Checks slices at `start(slices)`, which starts a live origin, always at the same address, and gives it with
 * `stop()`. `file`: the path and the number of records of an indexed file over 8 MiB.
 */
export async function checkSlices(browser, start, file) {
  let origin = await start('16k');
  const page = await browser.newPage();
  try {
    const url = `${origin.url}${file.path}`;
    const keys = keysOf(file.records);
    const opening = await fetch(url, { headers: { Range: 'bytes=0-0' } });
    if (opening.headers.get('X-Foliwake-Slices') === null) {
      console.log('slices: not checked, this engine has none');
      return;
    }
    const inNode = await checkNode(url, keys);
    const script = await readerScript();
    const fromNetwork = await watchSlices(page);
    const visit = async () => {
      fromNetwork.length = 0;
      await page.goto(`${origin.url}/games`);
      await page.evaluate(script);
      const { lengths, transport, fallback } = await lookUp(page, url, keys);
      assert.deepEqual([lengths, transport, fallback], [Array(LOOKUPS).fill(1000), 'slices', null]);
      return fromNetwork.length;
    };
    const first = await visit();
    assert.ok(first > 0);
    assert.equal(await visit(), 0, 'a repeated visit asks for no slice');

    await origin.stop();
    origin = await start(null);
    const others = keys.map((id) => id - 100);
    for (const id of others) assert.equal((await inNode.get([id])).length, 1000);
    assert.deepEqual([inNode.stats.transport, inNode.stats.fallback], ['ranges', 'status']);
    const after = await lookUp(page, url, others);
    assert.deepEqual([after.transport, after.fallback], ['ranges', 'status']);
    console.log(`slices: ok, ${first} from the network on a first visit, none on the second; then ranges`);
  } finally {
    await page.close();
    await origin.stop();
  }
}

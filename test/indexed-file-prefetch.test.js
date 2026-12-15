// The memory and the background reads of the indexed file reader: what is kept, what `prefetch` may request, and that
// its failures stay silent.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Prefetcher } from '../packages/client/dist/indexed-file/prefetch.js';
import { DEPARTURES, flatTimetableFile, HASHES, hashesFile, timetableFile } from './helpers/indexed-file-fixtures.js';
import { withFile } from './helpers/open-indexed-file.js';

const TIMEOUT = { timeout: 30_000 };
const FAR = ['stop-2', 2, 600];

describe('cache and background reads', () => {
  test('the cache is bounded by its number of blocks and by its bytes', TIMEOUT, async () => {
    const reread = (options) =>
      withFile(flatTimetableFile(), async (file, { cost }) => {
        await file.get(FAR);
        await file.get(['Ω', 2, 600]);
        return (await cost(() => file.get(FAR))).requests;
      }, options);
    assert.equal(await reread({}), 0);
    assert.equal(await reread({ cacheBlocks: 1 }), 1);
    assert.equal(await reread({ cacheBytes: 10_000 }), 1);
    assert.equal(await reread({ cacheBytes: 100 }), 1);
  });

  test('prefetch: later calls need no request; the budget bounds one call', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { cost }) => {
      await file.prefetch([FAR, ['Ω', 2, 600]]);
      const { requests } = await cost(async () => {
        await file.get(FAR);
        await file.get(['Ω', 2, 600]);
      });
      assert.equal(requests, 0);
    });
    const budget = { prefetchBudgetBytes: 20_000 };
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      const keys = DEPARTURES.slice(200).map((d) => d.parts);
      for (const target of [keys, { from: ['stop-2'] }]) {
        const { requests, bytes } = await cost(() => file.prefetch(target));
        assert.ok(requests > 0 && bytes <= 20_000, `${requests} requests, ${bytes} bytes`);
      }
    }, budget);
  });

  test('prefetch reads and charges a block once, however often it is named, stored or failed', TIMEOUT, async () => {
    const eight = Array(8).fill(FAR);
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      const { requests, bytes } = await cost(() => file.prefetch(eight));
      assert.equal(requests, 1);
      assert.ok(bytes <= 6000, `${bytes} bytes`);
    }, { parallel: 1, prefetchBudgetBytes: 6000, cacheBytes: 1 });
    await withFile(timetableFile(), async (file, { server, cost }) => {
      server.misbehaviour = () => ({ status: 503, headers: {}, body: Buffer.alloc(0) });
      assert.equal((await cost(() => file.prefetch(Array(60).fill(FAR)))).requests, 1);
    });
    await withFile(hashesFile(), async (file, { cost }) => {
      const { requests } = await cost(() => file.prefetch(Array(60).fill([HASHES.at(-1)])));
      assert.equal(requests, 2, 'its index page and its block');
    }, { cacheBytes: 1 });
  });

  test('a budget of nothing asks for nothing', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      assert.equal((await cost(() => file.prefetch([FAR, ['Ω', 2, 0]]))).requests, 0);
      assert.equal((await cost(() => file.prefetch({ from: FAR }))).requests, 0);
    }, { prefetchBudgetBytes: 0 });
  });

  test('the first read that does not fit ends the call, though a smaller one would fit', TIMEOUT, async () => {
    const small = ['Ω', 4_294_967_295, 1140]; // alone in the last block
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      assert.equal((await cost(() => file.prefetch([FAR, small]))).requests, 0);
      assert.equal((await cost(() => file.prefetch([small]))).requests, 1);
    }, { parallel: 1, prefetchBudgetBytes: 1500 });
  });

  test('a range starts no more workers than the file has blocks', TIMEOUT, async () => {
    for (const blockCount of [0, 1, 3]) {
      let workers = 0;
      const signal = {
        // Each worker looks at the signal once before it finds that there is nothing to read.
        get aborted() {
          workers += 1;
          return false;
        },
      };
      const reads = { lists: [], opened: { header: { blockCount } } };
      await new Prefetcher(reads, 16, 1000).range({ low: new Uint8Array(0), high: null }, signal);
      assert.equal(workers, blockCount);
    }
  });

  test('prefetch runs at most `parallel` reads at once, over all its calls', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { server }) => {
      let open;
      server.gate = new Promise((resolve) => (open = resolve));
      const calls = [file.prefetch({ from: ['stop-2'] }), file.prefetch({ from: ['Ω'] })];
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(server.requests.length, 1 + 2);
      open();
      await Promise.all(calls);
      assert.ok(server.requests.length > 3);
    }, { parallel: 2 });
  });

  test('a failed prefetch is silent; the call that needs the block reports it', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { server }) => {
      server.misbehaviour = () => ({ status: 500, headers: {}, body: Buffer.alloc(0) });
      await file.prefetch([FAR]);
      await file.prefetch({ from: ['stop-2'] });
      await assert.rejects(file.get(FAR), { code: 'HTTP', status: 500 });
      server.misbehaviour = null;
      assert.ok(await file.get(FAR), 'a failure is not remembered');
    });
  });
});

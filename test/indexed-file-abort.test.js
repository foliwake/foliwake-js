// Cancellation in the indexed file reader: a read several callers want runs once, ends when the last of them has
// gone, and never takes a caller with it that still waits.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { openIndexedFile } from '@foliwake/client/indexed-file';

import { flatTimetableFile } from './helpers/indexed-file-fixtures.js';
import { withServer } from './helpers/range-server.js';

const TIMEOUT = { timeout: 30_000 };
const FAR = ['stop-2', 2, 600];
const aborted = { name: 'AbortError' };
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `holds` is true; the test's own timeout ends a wait in vain. */
async function until(holds) {
  while (!holds()) await tick(5);
}

/** An open file whose next answers wait for `release()`. */
function withHeldServer(use, options) {
  return withServer(flatTimetableFile(), async (server) => {
    const file = await openIndexedFile(server.url, options);
    let release;
    server.gate = new Promise((resolve) => (release = resolve));
    try {
      await use(file, { server, release });
    } finally {
      release();
    }
  });
}

describe('shared reads', () => {
  test('two callers of one block share one request; one leaving does not disturb the other', TIMEOUT, async () => {
    await withHeldServer(async (file, { server, release }) => {
      const controller = new AbortController();
      const first = file.get(FAR, { signal: controller.signal });
      const second = file.get(FAR);
      await until(() => server.requests.length === 2);
      controller.abort();
      await assert.rejects(first, aborted);
      release();
      assert.ok(await second);
      assert.equal(server.requests.length, 2, 'the opening and one block');
      assert.deepEqual([file.stats.aborted, server.closed], [0, 0]);
    });
  });

  test('the request is aborted when the last caller has gone, and not before', TIMEOUT, async () => {
    await withHeldServer(async (file, { server }) => {
      const controllers = [new AbortController(), new AbortController()];
      const calls = controllers.map(({ signal }) => file.get(FAR, { signal }));
      const ends = calls.map((call) => assert.rejects(call, aborted));
      await until(() => server.requests.length === 2);
      controllers[0].abort();
      await ends[0];
      await tick(30);
      assert.deepEqual([file.stats.aborted, server.closed], [0, 0]);
      controllers[1].abort();
      await ends[1];
      await until(() => server.closed === 1);
      assert.equal(file.stats.aborted, 1);
    });
  });

  test('a caller that comes right after the abort gets a read of its own', TIMEOUT, async () => {
    await withHeldServer(async (file, { server, release }) => {
      const controller = new AbortController();
      const first = file.get(FAR, { signal: controller.signal });
      const firstEnd = assert.rejects(first, aborted);
      await until(() => server.requests.length === 2);
      controller.abort();
      const second = file.get(FAR); // in the same turn: the aborted read has not settled yet
      release();
      await firstEnd;
      assert.ok(await second);
      assert.equal(server.requests.length, 3);
      assert.ok(await file.get(FAR), 'and the aborted one did not spoil the cache');
      assert.equal(server.requests.length, 3);
    });
  });

  test('a prefetch that is aborted does not end a lookup of the same block', TIMEOUT, async () => {
    await withHeldServer(async (file, { server, release }) => {
      const controller = new AbortController();
      const background = file.prefetch([FAR], { signal: controller.signal });
      const lookup = file.get(FAR);
      await until(() => server.requests.length === 2);
      controller.abort();
      await background;
      release();
      assert.ok(await lookup);
      assert.equal(server.requests.length, 2);
    });
  });

  test('an aborted prefetch starts none of the reads that wait for their turn', TIMEOUT, async () => {
    await withHeldServer(async (file, { server }) => {
      const controller = new AbortController();
      const background = file.prefetch({ from: ['stop-2'] }, { signal: controller.signal });
      await until(() => server.requests.length === 2);
      controller.abort();
      await background;
      await tick(30);
      assert.equal(server.requests.length, 2);
    }, { parallel: 1 });
  });
});

describe('iterations', () => {
  test('an abort ends the loop at the next record: inside a page, at its end, and in whole mode', TIMEOUT, async () => {
    await withServer(flatTimetableFile(), async (server) => {
      server.servesWhole = true;
      for (const options of [{}, { whole: true }]) {
        const file = await openIndexedFile(server.url, options);
        for (const [limit, stopAt] of [[10, 1], [10, 10], [1, 1]]) {
          const controller = new AbortController();
          let seen = 0;
          const loop = async () => {
            for await (const entry of file.scanEach({ limit, signal: controller.signal })) {
              assert.ok(entry);
              seen += 1;
              if (seen === stopAt) controller.abort();
            }
          };
          await assert.rejects(loop(), aborted);
          assert.equal(seen, stopAt);
        }
      }
    });
  });

  test('an iteration that is made and left alone fails nothing', TIMEOUT, async () => {
    await withServer(flatTimetableFile(), async (server) => {
      const file = await openIndexedFile(server.url);
      const entries = file.scanEach({ limit: 0 });
      await tick(20); // an unhandled rejection would fail this test
      await assert.rejects(entries.next(), { code: 'INVALID_ARGUMENT' });
    });
  });

  test('an aborted prefetch does not wait behind the reads of another one', TIMEOUT, async () => {
    await withHeldServer(async (file, { server, release }) => {
      const slow = file.prefetch([FAR]);
      await until(() => server.requests.length === 2);
      const controller = new AbortController();
      const queued = file.prefetch([['Ω', 2, 600]], { signal: controller.signal });
      await tick(20);
      controller.abort();
      await queued;
      release();
      await slow;
      assert.equal(server.requests.length, 2);
      await file.prefetch([['Ω', 2, 600]]);
      assert.equal(server.requests.length, 3, 'its place is free again');
    }, { parallel: 1 });
  });
});

describe('signals', () => {
  test('a signal aborted before the call sends nothing, also for a block in memory', TIMEOUT, async () => {
    await withServer(flatTimetableFile(), async (server) => {
      const signal = AbortSignal.abort();
      await assert.rejects(openIndexedFile(server.url, { signal }), aborted);
      assert.equal(server.requests.length, 0);
      const file = await openIndexedFile(server.url);
      await file.get(FAR);
      await assert.rejects(file.get(FAR, { signal }), aborted);
      await assert.rejects(file.scan({ signal }), aborted);
      await file.prefetch([['Ω', 2, 600]], { signal });
      assert.equal(server.requests.length, 2);
    });
  });

  test('the opening can be aborted; its signal does not end later calls', TIMEOUT, async () => {
    await withServer(flatTimetableFile(), async (server) => {
      const controller = new AbortController();
      const file = await openIndexedFile(server.url, { signal: controller.signal });
      controller.abort();
      assert.ok(await file.get(FAR));
      let release;
      server.gate = new Promise((resolve) => (release = resolve));
      const second = new AbortController();
      const opening = assert.rejects(openIndexedFile(server.url, { signal: second.signal }), aborted);
      await until(() => server.requests.length === 3);
      second.abort();
      await opening;
      release();
    });
  });

  test('a page rejects with the reason its signal was given', TIMEOUT, async () => {
    await withHeldServer(async (file, { server }) => {
      const reason = new Error('the block was removed');
      const controller = new AbortController();
      const page = file.prefix(['stop-2'], { signal: controller.signal });
      const end = assert.rejects(page, reason);
      await until(() => server.requests.length === 2);
      controller.abort(reason);
      await end;
    });
  });

  test('an iteration that fails reports it once, at the loop', TIMEOUT, async () => {
    await withHeldServer(async (file, { server }) => {
      const controller = new AbortController();
      const loop = (async () => {
        for await (const entry of file.scanEach({ from: ['stop-2'], signal: controller.signal })) assert.fail(entry);
      })();
      const end = assert.rejects(loop, aborted);
      await until(() => server.requests.length === 2);
      controller.abort();
      await end;
      await tick(10); // an unhandled rejection would fail this test
    });
  });
});

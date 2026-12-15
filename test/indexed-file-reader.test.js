// The indexed file reader of @foliwake/client over HTTP: lookups, pages, cursors, budgets, background reads. The
// server answers only what a large file's server answers: one range with both ends, at most 2 MiB.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { openIndexedFile } from '@foliwake/client/indexed-file';

import {
  DEPARTURES,
  flatTimetableFile,
  HASHES,
  hashesFile,
  namesFile,
  timetableFile,
  wordsFile,
} from './helpers/indexed-file-fixtures.js';
import { withServer } from './helpers/range-server.js';

const TIMEOUT = { timeout: 30_000 };
const FAR = ['stop-2', 2, 600];
const payloadOf = (parts) => DEPARTURES.find((d) => d.parts.join('/') === parts.join('/')).payload;
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const invalid = { name: 'IndexedFileError', code: 'INVALID_ARGUMENT' };

/** Opens `file` on a server of its own; `cost` is what a call added to the stats. */
function withFile(file, use, options) {
  return withServer(file, async (server) => {
    const open = await openIndexedFile(server.url, options);
    const cost = async (call) => {
      const before = open.stats;
      const result = await call();
      return { result, requests: open.stats.requests - before.requests, bytes: open.stats.bytes - before.bytes };
    };
    return use(open, { server, cost });
  });
}

/** Every page of a call, by cursors. */
async function allPages(call, options = {}) {
  const pages = [await call(options)];
  while (pages.at(-1).next !== null) {
    assert.equal(pages.at(-1).complete, false);
    assert.ok(pages.at(-1).rows.length > 0, 'a page that is not the last has a row');
    assert.ok(pages.length < 2000, 'the pages end');
    pages.push(await call({ ...options, after: pages.at(-1).next }));
  }
  assert.equal(pages.at(-1).complete, true);
  return pages;
}

describe('opening and lookups', () => {
  test('opening is one request of exactly the first 64 KiB; meta says what the file is', TIMEOUT, async () => {
    const bytes = timetableFile();
    await withFile(bytes, (file, { server }) => {
      assert.deepEqual(server.requests, ['bytes=0-65535']);
      assert.deepEqual(file.stats, { requests: 1, bytes: 65_536, cacheHits: 0, aborted: 0 });
      const { tag, payload, columns, primaryKey, records, bytes: size } = file.meta;
      assert.deepEqual([tag, payload, columns, primaryKey], ['timetable/1', 'bytes', null, null]);
      assert.deepEqual([records, size], [DEPARTURES.length, bytes.length]);
      assert.ok(Object.isFrozen(file.meta) && Object.isFrozen(file.meta.key));
    });
  });

  test('a cold lookup is two requests, one with its leaf page in memory, none when repeated', TIMEOUT, async () => {
    await withFile(hashesFile(), async (file, { cost }) => {
      const [last, neighbour] = [HASHES.at(-1), HASHES.at(-2)];
      const cold = await cost(() => file.get([last]));
      assert.equal(hex(cold.result), hex(last.subarray(0, 8)));
      assert.equal(cold.requests, 2);
      assert.equal((await cost(() => file.get([neighbour]))).requests, 1);
      assert.equal((await cost(() => file.get([last]))).requests, 0);
    });
  });

  test('every record is found, each read one range with both ends', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { server }) => {
      for (const { parts, payload } of DEPARTURES) assert.equal(hex(await file.get(parts)), hex(payload));
      assert.ok(server.requests.every((range) => /^bytes=\d+-\d+$/.test(range)));
    });
  });

  test('one level: a cold lookup is one more request', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      assert.equal((await cost(() => file.get(FAR))).requests, 1);
    });
  });

  test('a missing key is null: before, between and behind the records', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file) => {
      for (const parts of [['', 0, 0], ['stop-12', 2, 61], ['stop-11', 1, 0], ['\u{10FFFD}', 1, 0]]) {
        assert.equal(await file.get(parts), null);
      }
    });
  });

  test('a returned value is the caller\'s own: changing it does not change the cache', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file) => {
      (await file.get(FAR)).fill(0);
      assert.equal(hex(await file.get(FAR)), hex(payloadOf(FAR)));
    });
  });

  test('a refused argument is INVALID_ARGUMENT and sends nothing', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { cost }) => {
      const refused = async () => {
        const keys = [[], ['a'], ['a', 1, 1, 1], ['a', -1, 1], ['a', 1.5, 1], ['a', '1', 1], ['a', null, 1], 'a'];
        for (const key of keys) await assert.rejects(file.get(key), invalid);
        await assert.rejects(file.prefetch([['a']]), invalid);
        await assert.rejects(file.scan({ limit: 0 }), invalid);
        await assert.rejects(file.scan({ budget: { requests: -1 } }), invalid);
        await assert.rejects(file.prefix(['a', 1], { startsWith: 'x' }), invalid, 'the next part is a number');
        await assert.rejects(file.prefix([], { startsWith: 'a', from: ['a'] }), invalid);
        await assert.rejects(file.prefix(['a'], { from: [1, 1, 1] }), invalid);
        for (const after of ['', 'k1.', 'x', 'k1.A', 'k1.a+b', null, `k1.${'A'.repeat(3000)}`]) {
          await assert.rejects(file.scan({ after }), invalid);
        }
      };
      assert.equal((await cost(refused)).requests, 0);
    });
  });

  test('bad options are refused before the request', TIMEOUT, async () => {
    await withServer(timetableFile(), async (server) => {
      for (const options of [{ cacheBlocks: 0 }, { cacheBytes: 1.5 }, { parallel: 0 }, { accept: 'timetable/1' }]) {
        await assert.rejects(openIndexedFile(server.url, options), invalid);
      }
      assert.equal(server.requests.length, 0);
    });
  });
});

/** Compares key parts as the file orders them. */
function compareParts(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const order = typeof a[i] === 'string' ? Buffer.compare(Buffer.from(a[i]), Buffer.from(b[i])) : a[i] - b[i];
    if (order !== 0) return order;
  }
  return 0;
}

const payloadsWhere = (keep) => DEPARTURES.filter(({ parts }) => keep(parts)).map((d) => hex(d.payload));

describe('ranges', () => {
  const bounds = [[], ['a'], ['a', 2], ['ab', 1, 60], ['stop-1'], ['stop-12', 4_294_967_295], ['zz'], ['Ω', 2, 1140]];

  test('scan: from inclusive, to exclusive, any number of leading parts', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file) => {
      for (const from of bounds) {
        for (const to of bounds) {
          const isEnd = (parts) => to.length > 0 && compareParts(parts, to) >= 0;
          const expected = payloadsWhere((parts) => compareParts(parts, from) >= 0 && !isEnd(parts));
          const pages = await allPages((options) => file.scan({ from, to, ...options }), { limit: 37 });
          assert.deepEqual(pages.flatMap((page) => page.rows).map(hex), expected, JSON.stringify([from, to]));
        }
      }
    });
  });

  test('prefix: parts match whole, `from` bounds the parts behind them', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file) => {
      for (const parts of [...bounds, ['stop-'], ['stop-123', 1]]) {
        const expected = payloadsWhere((key) => compareParts(key, parts) === 0);
        const pages = await allPages((options) => file.prefix(parts, options), { limit: 7 });
        assert.deepEqual(pages.flatMap((page) => page.rows).map(hex), expected, JSON.stringify(parts));
      }
      const late = await file.prefix(['stop-12', 2], { from: [1080] });
      assert.deepEqual(late.rows.map(hex), [payloadOf(['stop-12', 2, 1080]), payloadOf(['stop-12', 2, 1140])].map(hex));
      assert.deepEqual([late.complete, late.next], [true, null]);
    });
  });

  test('startsWith: the beginning of the next text part, in keys of two parts and of one', TIMEOUT, async () => {
    await withFile(namesFile(), async (file) => {
      const ids = async (...args) => (await file.prefix(...args)).rows.map((row) => row.id);
      assert.deepEqual(await ids([], { startsWith: 'ike' }), ['1', '2', '3', '4']);
      assert.deepEqual(await ids([], { startsWith: 'ikea' }), ['2', '3']);
      assert.deepEqual(await ids([], { startsWith: '' }), ['1', '2', '3', '4', '5']);
      assert.deepEqual(await ids(['ike']), ['1'], 'a whole part does not match a longer one');
      assert.deepEqual(await ids(['ikea'], { startsWith: '3' }), ['3']);
      assert.deepEqual(await ids([], { startsWith: 'x' }), []);
    });
    await withFile(wordsFile(), async (file) => {
      const ids = async (...args) => (await file.prefix(...args)).rows.map((row) => row.id);
      assert.deepEqual(await ids([], { startsWith: 'ike' }), ['ike', 'ikea', 'ikeb']);
      assert.deepEqual(await ids(['ike']), ['ike']);
      assert.deepEqual(await ids([], { startsWith: '' }), ['ike', 'ikea', 'ikeb', 'il']);
    });
  });

  test('for await gives records with keys; `limit` counts over pages; a break ends the reads', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { cost }) => {
      const seen = [];
      for await (const { key, value } of file.scan({ limit: 333 })) {
        assert.ok(key instanceof Uint8Array);
        seen.push(hex(value));
      }
      assert.deepEqual(seen, DEPARTURES.slice(0, 333).map((d) => hex(d.payload)));
      const { requests } = await cost(async () => {
        for await (const entry of file.prefix(['Ω'], { limit: 50, budget: { requests: 1 } })) if (entry) break;
      });
      assert.ok(requests <= 2, `${requests} requests`);
    });
  });

  test('the end of a range is known from the index: no read behind the last block', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      // Block 70 holds records 490 to 496; its last record is the page's last.
      const from = DEPARTURES[490].parts;
      const to = DEPARTURES[497].parts;
      const { result, requests } = await cost(() => file.scan({ from, to, limit: 7 }));
      assert.deepEqual([result.rows.length, result.complete, requests], [7, true, 1]);
    });
  });
});

describe('budgets', () => {
  test('a page stops at its budget with a cursor, and the pages together are the range', TIMEOUT, async () => {
    await withFile(hashesFile(), async (file) => {
      const options = { from: [HASHES[2190]], budget: { requests: 2 } };
      const pages = await allPages((more) => file.scan(more), options);
      const expected = HASHES.slice(2190).map((hash) => hex(hash.subarray(0, 8)));
      assert.deepEqual(pages.flatMap((page) => page.rows).map(hex), expected);
    });
    for (const bytes of [timetableFile(), flatTimetableFile()]) {
      for (const budget of [{ requests: 0 }, { requests: 1 }, { requests: 3 }, { bytes: 1 }, { bytes: 13_000 }]) {
        await withFile(bytes, async (file) => {
          const pages = await allPages((options) => file.prefix(['stop-2'], options), { budget });
          const rows = pages.flatMap((page) => page.rows).map(hex);
          assert.deepEqual(rows, payloadsWhere(([stop]) => stop === 'stop-2'));
          assert.ok(pages.length > 2, 'the budget did cut pages');
        });
      }
    }
  });

  test('a budget is passed only as far as the first record needs', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { cost }) => {
      const first = await cost(() => file.prefix(['stop-2'], { budget: { requests: 0 } }));
      assert.ok(first.result.rows.length > 0 && first.requests <= 3, `${first.requests} requests`);
      const second = await cost(() => file.prefix(['Ω'], { budget: { requests: 3 } }));
      assert.ok(second.requests <= 3, `${second.requests} requests`);
      assert.equal(second.result.complete, false);
    });
  });

  test('an empty range is complete, whatever the budget', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file) => {
      const options = { budget: { requests: 0, bytes: 0 } };
      for (const page of [await file.prefix(['stop-'], options), await file.scan({ from: ['b'], to: ['a'] })]) {
        assert.deepEqual(page, { rows: [], complete: true, next: null });
      }
    });
  });
});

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

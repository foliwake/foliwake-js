// The indexed file reader of @foliwake/client over HTTP: lookups, pages, cursors, budgets, background reads. The
// server answers only what a large file's server answers: one range with both ends, at most 2 MiB.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { openIndexedFile } from '@foliwake/client/indexed-file';

import { encodeKey } from '../packages/client/dist/indexed-file/format/keys.js';
import { keyPrefix } from '../packages/client/dist/indexed-file/key-prefix.js';

import {
  DEPARTURES,
  flatTimetableFile,
  HASHES,
  hashesFile,
  namesFile,
  TIMETABLE_META,
  timetableFile,
  wordsFile,
} from './helpers/indexed-file-fixtures.js';
import { buildFile, bytesRecord } from './helpers/indexed-file-writer.js';
import { withFile } from './helpers/open-indexed-file.js';
import { withServer } from './helpers/range-server.js';

const TIMEOUT = { timeout: 30_000 };
const FAR = ['stop-2', 2, 600];
const payloadOf = (parts) => DEPARTURES.find((d) => d.parts.join('/') === parts.join('/')).payload;
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const invalid = { name: 'IndexedFileError', code: 'INVALID_ARGUMENT' };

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
      const reading = { transport: 'ranges', fallback: null };
      assert.deepEqual(file.stats, { requests: 1, bytes: 65_536, cacheHits: 0, aborted: 0, ...reading });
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
        await assert.rejects(file.prefetch(Array(1001).fill(FAR)), invalid);
        for (const bytes of [[], [1], Array(1025).fill(97)]) {
          await assert.rejects(file.get(Uint8Array.from(bytes)), invalid);
        }
        await assert.rejects(file.prefix([], { startsWith: 5 }), invalid);
        await assert.rejects(file.scanEach({ limit: 0 }).next(), invalid);
        await assert.rejects(file.prefixEach(['a', 'b']).next(), invalid);
        await assert.rejects(file.scan({ limit: 0 }), invalid);
        await assert.rejects(file.scan({ budget: { requests: -1 } }), invalid);
        await assert.rejects(file.prefix(['a', 1], { startsWith: 'x' }), invalid, 'the next part is a number');
        await assert.rejects(file.prefix(['a', 1, 1], { startsWith: 'x' }), invalid, 'no part follows');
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
      const refused = [
        { cacheBlocks: 0 },
        { cacheBytes: 1.5 },
        { parallel: 0 },
        { parallel: 17 },
        { accept: 'timetable/1' },
      ];
      for (const options of refused) {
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

  test('scanEach and prefixEach give every record, up to `limit`, behind a cursor', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file) => {
      const valuesOf = async (entries) => (await Array.fromAsync(entries)).map(({ value }) => hex(value));
      const all = DEPARTURES.map((d) => hex(d.payload));
      assert.deepEqual(await valuesOf(file.scanEach()), all);
      assert.deepEqual(await valuesOf(file.scanEach({ limit: 333 })), all.slice(0, 333));
      const { next } = await file.scan({ limit: 10 });
      assert.deepEqual(await valuesOf(file.scanEach({ after: next, limit: 5 })), all.slice(10, 15));
      const stop = payloadsWhere(([name]) => name === 'stop-2');
      assert.deepEqual(await valuesOf(file.prefixEach(['stop-2'])), stop);
    });
  });

  test('the key of an iterated record finds it again, in a lookup and in a prefetch', TIMEOUT, async () => {
    await withFile(timetableFile(), async (file, { cost }) => {
      for await (const { encodedKey, value } of file.scanEach({ from: FAR, limit: 20 })) {
        assert.equal(hex(await file.get(encodedKey)), hex(value));
      }
      const [{ encodedKey }] = await Array.fromAsync(file.prefixEach(['Ω', 2], { limit: 1 }));
      await file.prefetch([encodedKey]);
      assert.equal((await cost(() => file.get(encodedKey))).requests, 0);
    });
  });

  test('an iteration reads nothing before its loop, then one block at a time, until a break', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      const unused = await cost(async () => file.scanEach({ from: FAR }));
      assert.equal(unused.requests, 0);
      const { requests } = await cost(async () => {
        for await (const entry of unused.result) if (entry) break;
      });
      assert.equal(requests, 1);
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

describe('an iteration whose next block fails', () => {
  /** Iterates until the failure; returns how many records came first. */
  async function countUntilFailure(entries) {
    let count = 0;
    const loop = async () => {
      for await (const entry of entries) if (entry) count += 1;
    };
    await assert.rejects(loop(), { code: 'HTTP', status: 503 });
    return count;
  }
  const failing = () => ({ status: 503, headers: {}, body: Buffer.alloc(0) });

  test('every record of the opening comes first, without a request', TIMEOUT, async () => {
    for (const bytes of [flatTimetableFile(), timetableFile()]) {
      await withFile(bytes, async (file, { server, cost }) => {
        server.misbehaviour = failing;
        const first = await cost(() => file.scanEach().next());
        assert.equal(hex(first.result.value.value), hex(DEPARTURES[0].payload));
        assert.equal(first.requests, 0);
        const { result, requests } = await cost(() => countUntilFailure(file.scanEach()));
        assert.ok(result >= 70 && result % 7 === 0, `${result} records: whole blocks`);
        assert.equal(requests, 1);
      });
    }
  });

  test('every record of the blocks in memory comes first', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { server }) => {
      const from = DEPARTURES[490].parts; // the first record of a block
      await file.scan({ from, limit: 21 });
      server.misbehaviour = failing;
      assert.equal(await countUntilFailure(file.scanEach({ from })), 21);
    });
  });

  test('an iteration asks for the next block only when its first record is wanted', TIMEOUT, async () => {
    await withFile(flatTimetableFile(), async (file, { cost }) => {
      const entries = file.scanEach({ from: DEPARTURES[490].parts });
      const take = (count) => cost(async () => {
        for (let i = 0; i < count; i += 1) await entries.next();
      });
      assert.equal((await take(7)).requests, 1);
      assert.equal((await take(1)).requests, 1);
    });
  });
});

describe('prefixes at the limits of a key', () => {
  const startsWith = async (file, parts, text) => (await file.prefix(parts, { startsWith: text })).rows.length;

  test('startsWith on the last of eight parts', TIMEOUT, async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'tail'];
    const meta = { key: names.map((name) => ({ name, type: 'string' })), payload: 'bytes', tag: 'eight/1' };
    const lead = names.slice(0, 7);
    const records = ['x', 'xy', 'y'].map((tail) => bytesRecord(meta, [...lead, tail], Buffer.from(tail)));
    await withFile(buildFile({ meta, blocks: [records] }), async (file) => {
      assert.equal(await startsWith(file, lead, 'x'), 2);
      assert.equal(await startsWith(file, names.slice(0, 6), 'g'), 3);
      assert.equal((await file.prefix(lead)).rows.length, 3);
    });
  });

  test('startsWith in keys of exactly 1,024 bytes, also with zero bytes in the text', TIMEOUT, async () => {
    const key = ['name', 'id'].map((name) => ({ name, type: 'string' }));
    const meta = { key, payload: 'bytes', tag: 'long/1' };
    const long = 'b'.repeat(1019);
    const zeros = `\u0000${'c'.repeat(1017)}`;
    const records = [zeros, long].map((id) => bytesRecord(meta, ['a', id], Buffer.from('1')));
    assert.deepEqual(records.map((record) => record.key.length), [1024, 1024]);
    await withFile(buildFile({ meta, blocks: [records] }), async (file) => {
      assert.equal(await startsWith(file, ['a'], long), 1);
      assert.equal(await startsWith(file, ['a'], zeros), 1);
      assert.equal(await startsWith(file, ['a'], '\u0000'), 1);
      assert.equal(await startsWith(file, ['a'], `${long}b`), 0, 'longer than any key can hold, not too long to ask');
      await assert.rejects(file.prefix(['a'], { startsWith: 'b'.repeat(1025) }), invalid);
    });
  });

  test('the limit counts bytes, not characters, also in a key of one string part', TIMEOUT, async () => {
    const meta = { key: [{ name: 'id', type: 'string' }], payload: 'bytes', tag: 'one/1' };
    const longest = 'é'.repeat(512);
    const records = [bytesRecord(meta, [longest], Buffer.from('1'))];
    await withFile(buildFile({ meta, blocks: [records] }), async (file) => {
      assert.equal(await startsWith(file, [], longest), 1);
      await assert.rejects(file.prefix([], { startsWith: 'é'.repeat(513) }), invalid);
    });
  });

  test('startsWith in a key of one string part: zero bytes are stored as they are', TIMEOUT, async () => {
    const meta = { key: [{ name: 'id', type: 'string' }], payload: 'bytes', tag: 'one/1' };
    const records = ['\u0000a', '\u0000b', 'a'].map((id) => bytesRecord(meta, [id], Buffer.from('1')));
    await withFile(buildFile({ meta, blocks: [records] }), async (file) => {
      assert.equal(await startsWith(file, [], '\u0000a'), 1);
      assert.equal(await startsWith(file, [], '\u0000'), 2);
    });
  });

  test('a whole prefix of every length is the beginning of the whole key', () => {
    const key = [...TIMETABLE_META.key, { name: 'name', type: 'string' }, { name: 'n', type: 'i64' }];
    const parts = ['a\u0000é', 7, 8, 'Ω\u0000', -3];
    const whole = hex(encodeKey(key, parts));
    for (let count = 0; count <= parts.length; count += 1) {
      const prefix = hex(keyPrefix(key, parts.slice(0, count)));
      assert.ok(whole.startsWith(prefix) && (count === 0 || prefix.length > 0), `${count} parts`);
    }
    assert.equal(hex(keyPrefix(key, parts)), whole);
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

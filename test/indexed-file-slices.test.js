// Public slices in the indexed file reader: when they are used, what they cost against the published limits, and how
// each failure ends. The server of helpers/slice-server.js serves them as documented, counts, and lies on request.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { openIndexedFile } from '@foliwake/client/indexed-file';

import { slicesOf as slicesOfPart } from '../packages/client/dist/indexed-file/slices.js';
import {
  DEPARTURES,
  flatTimetableFile,
  HASHES,
  hashesFile,
  NAMES_META,
  noise,
  timetableFile,
} from './helpers/indexed-file-fixtures.js';
import { buildFile, bytesRecord, chunks, member, rowRecords } from './helpers/indexed-file-writer.js';
import { bytesAsked, partsOf, SLICE, SLICE_LIES, slicesOf, withSliceServer } from './helpers/slice-server.js';

const TIMEOUT = { timeout: 30_000 };
const aborted = { name: 'AbortError' };
const FLAT = flatTimetableFile();
const FLAT_BLOCKS = await partsOf(FLAT);
const PER_BLOCK = 7;

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const ofKind = (server, kind) => server.requests.filter((entry) => entry.kind === kind);
const numbersOf = (server) => ofKind(server, 'slice').map(({ n }) => n).sort((a, b) => a - b);

/** Waits until `holds` is true; the test's own timeout ends a wait in vain. */
async function until(holds) {
  while (!holds()) await tick(5);
}

/** The first departure of a block of the flat file. */
const departureIn = (block) => DEPARTURES[block * PER_BLOCK];

/** The first block behind the opening that lies in this many slices. */
function blockWith(sliceCount) {
  const isBehind = ({ offset }) => offset > 5 * SLICE;
  const fits = (part) => isBehind(part) && slicesOf(FLAT, part).requests === sliceCount;
  const index = FLAT_BLOCKS.findIndex(fits);
  assert.ok(index > 0);
  return index;
}

/** Opens `file` on a server of its own and forgets the request of the opening. */
function withOpen(file, use, options) {
  return withSliceServer(file, async (server) => {
    const open = await openIndexedFile(server.url, options);
    server.requests.length = 0;
    return use(open, server);
  });
}

/** An open file whose next answers wait for `release()`. */
function withHeld(file, use, options) {
  return withOpen(file, async (open, server) => {
    let release;
    server.gate = new Promise((resolve) => (release = resolve));
    try {
      await use(open, server, release);
    } finally {
      release();
    }
  }, options);
}

describe('when slices are used', () => {
  test('a block is read as its one or two slices, with plain GETs', TIMEOUT, async () => {
    for (const count of [1, 2]) {
      const block = blockWith(count);
      await withOpen(FLAT, async (file, server) => {
        const { parts, payload } = departureIn(block);
        assert.deepEqual(Buffer.from(await file.get(parts)), payload);
        assert.deepEqual(numbersOf(server), slicesOf(FLAT, FLAT_BLOCKS[block]).numbers);
        assert.equal(server.requests.length, count);
        for (const { headers } of server.requests) {
          for (const name of ['range', 'cache-control', 'if-none-match']) assert.equal(headers[name], undefined);
        }
        const { requests, bytes, transport, fallback } = file.stats;
        assert.deepEqual([requests, bytes], [1 + count, 65_536 + count * SLICE]);
        assert.deepEqual([transport, fallback], ['slices', null]);
      });
    }
  });

  test('every record is the same by slices and by ranges, to the short last slice', TIMEOUT, async () => {
    assert.notEqual(FLAT.length % SLICE, 0);
    for (const slices of [true, false]) {
      await withOpen(FLAT, async (file, server) => {
        for (const { parts, payload } of DEPARTURES) assert.deepEqual(Buffer.from(await file.get(parts)), payload);
        assert.equal(ofKind(server, slices ? 'range' : 'slice').length, 0);
        assert.equal(numbersOf(server).includes(Math.floor(FLAT.length / SLICE)), slices);
      }, { slices });
    }
  });

  test('index pages come from slices too', TIMEOUT, async () => {
    await withOpen(hashesFile(), async (file, server) => {
      const hash = HASHES.at(-1);
      assert.deepEqual(Buffer.from(await file.get([hash])), hash.subarray(0, 8));
      assert.equal(ofKind(server, 'range').length, 0);
      assert.ok(server.requests.length >= 2);
    });
  });

  test('a part longer than a slice is one range', TIMEOUT, async () => {
    const meta = { key: [{ name: 'n', type: 'u32' }], payload: 'bytes', tag: 'sizes/1' };
    const text = (length, n) => Buffer.from(noise(`size ${n}`, length).toString('hex'));
    const payloads = [62_000, 13_000, 17_000].map(text);
    const records = payloads.map((payload, n) => bytesRecord(meta, [n], payload));
    const bytes = buildFile({ meta, blocks: chunks(records, 1) });
    const parts = await partsOf(bytes);
    assert.ok(parts[1].size <= SLICE && parts[2].size > SLICE);
    await withOpen(bytes, async (file, server) => {
      for (const [n, kind] of [[1, 'slice'], [2, 'range'], [0, 'range']]) {
        server.requests.length = 0;
        assert.deepEqual(Buffer.from(await file.get([n])), payloads[n]);
        assert.deepEqual([...new Set(server.requests.map((entry) => entry.kind))], [kind]);
      }
      assert.deepEqual([file.stats.transport, file.stats.fallback], ['slices', null]);
    });
  });

  test('the border is 16,384 bytes, wherever the part lies', () => {
    const numbers = (offset, size) => slicesOfPart('', 10 * SLICE + 5, { offset, size }).map(({ url }) => url);
    assert.deepEqual(numbers(SLICE, SLICE), ['1.bin']);
    assert.deepEqual(numbers(SLICE + 1, SLICE), ['1.bin', '2.bin']);
    assert.deepEqual(numbers(SLICE - 1, 2), ['0.bin', '1.bin']);
    assert.deepEqual(numbers(SLICE, SLICE + 1), []);
    const [, last] = slicesOfPart('', 10 * SLICE + 5, { offset: 10 * SLICE - 1, size: 6 });
    assert.deepEqual([last.url, last.offset, last.length], ['10.bin', 10 * SLICE, 5]);
  });

  /** The transport of a file opened at `url`, after one lookup that must succeed. */
  async function transportAt(server, url, options) {
    const file = await openIndexedFile(url, options);
    server.requests.length = 0;
    assert.ok(await file.get(departureIn(60).parts));
    const { transport, fallback } = file.stats;
    assert.equal(fallback, null);
    assert.equal(ofKind(server, 'slice').length > 0, transport === 'slices');
    return transport;
  }

  test('not without an offer in a known size, a strong ETag of the same name, or when refused', TIMEOUT, async () => {
    await withSliceServer(FLAT, async (server) => {
      const { hash, url } = server;
      const other = `"${'0'.repeat(64)}"`;
      const changes = [
        [{}, 'slices'],
        [{ offer: '32k, 16k' }, 'slices'],
        [{ offer: null }, 'ranges'],
        [{ offer: '' }, 'ranges'],
        [{ offer: '32k' }, 'ranges'],
        [{ offer: '16K' }, 'ranges'],
        [{ etag: null }, 'ranges'],
        [{ etag: `W/"${hash}"` }, 'ranges'],
        [{ etag: other }, 'ranges'],
      ];
      for (const [change, transport] of changes) {
        Object.assign(server, { offer: '16k', etag: undefined }, change);
        assert.equal(await transportAt(server, url), transport, JSON.stringify(change));
      }
      Object.assign(server, { offer: '16k', etag: undefined });
      assert.equal(await transportAt(server, url, { slices: false }), 'ranges');
      assert.equal(await transportAt(server, url, { slices: undefined }), 'slices');
    });
  });

  test('only at an address that names the content, also when a redirect led to it', TIMEOUT, async () => {
    const pages = new Map();
    await withSliceServer(FLAT, async (server) => {
      const { origin, path, url, hash } = server;
      pages.set('/latest.fwix', { status: 302, headers: { Location: path }, body: '' });
      pages.set('/out.fwix', { status: 302, headers: { Location: '/alias.fwix' }, body: '' });
      assert.equal(await transportAt(server, `${origin}/latest.fwix`), 'slices');
      assert.equal(await transportAt(server, `${url}#part`), 'slices');
      const aliases = ['/out.fwix', '/alias.fwix', `${path}?v=1`, `/files/${hash}.fwix`, `/media/${hash}.bin`];
      for (const alias of aliases) assert.equal(await transportAt(server, `${origin}${alias}`), 'ranges', alias);
    }, pages);
  });
});

describe('a fallback to ranges', () => {
  for (const [name, [reason, lie]] of Object.entries(SLICE_LIES)) {
    for (const which of ['the first slice', 'the second slice', 'both slices']) {
      test(`${name}, ${which}: one range gives the block, and the file stays on ranges`, TIMEOUT, async () => {
        const block = blockWith(2);
        const [first, second] = slicesOf(FLAT, FLAT_BLOCKS[block]).numbers;
        const wrong = which === 'both slices' ? [first, second] : [which === 'the first slice' ? first : second];
        await withOpen(FLAT, async (file, server) => {
          server.lie = (answer, n) => (wrong.includes(n) ? lie(answer, n) : answer);
          const { parts, payload } = departureIn(block);
          assert.deepEqual(Buffer.from(await file.get(parts)), payload);
          const ranges = ofKind(server, 'range');
          const { offset, size } = FLAT_BLOCKS[block];
          assert.deepEqual(ranges.map((range) => [range.first, range.last]), [[offset, offset + size - 1]]);
          assert.deepEqual([file.stats.transport, file.stats.fallback], ['ranges', reason]);
          await server.idle(reason === 'damaged' ? 5 : 3);
          const fresh = ofKind(server, 'slice').filter(({ isReload }) => isReload);
          assert.deepEqual(fresh.length, reason === 'damaged' ? 2 : 0);
          server.requests.length = 0;
          server.lie = null;
          assert.ok(await file.get(['Ω', 2, 600]));
          assert.deepEqual(server.requests.map(({ kind }) => kind), ['range'], 'one way, for this open file');
          assert.equal((await openIndexedFile(server.url)).stats.transport, 'slices', 'a new opening tries again');
        });
      });
    }
  }

  test('the other slice is cancelled when one is refused', TIMEOUT, async () => {
    const block = blockWith(2);
    const [, second] = slicesOf(FLAT, FLAT_BLOCKS[block]).numbers;
    await withOpen(FLAT, async (file, server) => {
      const never = new Promise(() => undefined);
      server.lie = (answer, n) => (n === second ? SLICE_LIES.notFound[1]() : { ...answer, after: never });
      assert.ok(await file.get(departureIn(block).parts));
      await until(() => server.closed === 1);
      assert.equal(file.stats.aborted, 1);
    });
  });

  test('a damaged index page falls back like a block', TIMEOUT, async () => {
    const bytes = hashesFile();
    const page = (await partsOf(bytes)).at(-1);
    await withOpen(bytes, async (file, server) => {
      const { numbers } = slicesOf(bytes, page);
      server.lie = (answer, n) => (numbers.includes(n) ? SLICE_LIES.damaged[1](answer) : answer);
      const hash = HASHES.at(-1);
      assert.deepEqual(Buffer.from(await file.get([hash])), hash.subarray(0, 8));
      await server.idle(2 * numbers.length + 2);
      const reloads = ofKind(server, 'slice').filter(({ isReload }) => isReload);
      assert.deepEqual(reloads.map(({ n }) => n).sort(), numbers);
      assert.equal(ofKind(server, 'range').length, 2, 'the index page, then its block');
      assert.equal(file.stats.fallback, 'damaged');
    });
  });

  /** A server whose damaged slices are asked again in vain: those bodies never end. Says when a reload was asked. */
  function stallReloads(server) {
    const never = new Promise(() => undefined);
    server.lie = (answer, n, { isReload }) => (isReload ? { ...answer, after: never } : SLICE_LIES.damaged[1](answer));
    return () => ofKind(server, 'slice').filter(({ isReload }) => isReload).length;
  }

  test('a reload that stalls delays neither the record nor the error, and is ended after a time', TIMEOUT, async () => {
    for (const isRangeWell of [true, false]) {
      await withOpen(FLAT, async (file, server) => {
        const reloads = stallReloads(server);
        if (!isRangeWell) server.rangeLie = () => ({ status: 503, headers: {}, body: '' });
        const { parts, payload } = departureIn(blockWith(2));
        const start = performance.now();
        if (isRangeWell) assert.deepEqual(Buffer.from(await file.get(parts)), payload);
        else await assert.rejects(file.get(parts), { code: 'HTTP', status: 503 });
        assert.ok(performance.now() - start < 2000);
        await until(() => reloads() === 2);
        assert.equal(server.closed, 0, 'the reload goes on');
        if (!isRangeWell) return;
        await until(() => server.closed === 2);
        assert.ok(performance.now() - start < 15_000);
      });
    }
  });

  test('the signal of the call ends its reload, also after the answer', TIMEOUT, async () => {
    await withOpen(FLAT, async (file, server) => {
      const reloads = stallReloads(server);
      const controller = new AbortController();
      assert.ok(await file.get(departureIn(blockWith(2)).parts, { signal: controller.signal }));
      await until(() => reloads() === 2);
      controller.abort();
      const start = performance.now();
      await until(() => server.closed === 2);
      assert.ok(performance.now() - start < 2000);
    });
  });

  test('reloads run beside the answers, at most `parallel` at once', TIMEOUT, async () => {
    await withOpen(FLAT, async (file, server) => {
      const reloads = stallReloads(server);
      let release;
      server.gate = new Promise((resolve) => (release = resolve));
      const blocks = [40, 46, 52, 58, 64];
      const calls = blocks.map((block) => file.get(departureIn(block).parts));
      await until(() => server.requests.length >= blocks.length);
      await tick(30);
      release();
      await Promise.all(calls);
      await tick(100);
      assert.ok(reloads() >= 2 && reloads() <= 4, `${reloads()} reloads`);
    }, { parallel: 2 });
  });

  test('every block of an iteration comes from slices', TIMEOUT, async () => {
    await withOpen(FLAT, async (file, server) => {
      let count = 0;
      for await (const { value } of file.scanEach({ from: ['stop-2'] })) count += value.length === 800 ? 1 : 0;
      assert.ok(count > 100);
      assert.equal(ofKind(server, 'range').length, 0);
    });
  });

  test('a failed reload is silent, and is not tried again', TIMEOUT, async () => {
    await withOpen(FLAT, async (file, server) => {
      server.lie = (answer, n, { isReload }) => (isReload ? { drop: true } : SLICE_LIES.damaged[1](answer));
      const block = blockWith(1);
      assert.ok(await file.get(departureIn(block).parts));
      await server.idle(3);
      await tick(30);
      assert.equal(ofKind(server, 'slice').length, 2);
      assert.equal(server.requests.length, 3);
    });
  });

  test('when the range fails too, the caller gets its error', TIMEOUT, async () => {
    const failures = [
      [() => ({ status: 503, headers: {}, body: '' }), { code: 'HTTP', status: 503 }],
      [(answer) => ({ ...answer, headers: { ...answer.headers, ETag: '"other"' } }), { code: 'FILE_CHANGED' }],
      [SLICE_LIES.damaged[1], { code: 'DAMAGED', name: 'IndexedFileError' }],
    ];
    for (const [rangeLie, error] of failures) {
      for (const lie of [SLICE_LIES.unavailable[1], SLICE_LIES.damaged[1]]) {
        await withOpen(FLAT, async (file, server) => {
          Object.assign(server, { lie, rangeLie });
          await assert.rejects(file.get(departureIn(60).parts), error);
          server.rangeLie = null;
          assert.ok(await file.get(departureIn(60).parts), 'a failure is not remembered');
        });
      }
    }
  });

  test('an offer followed by a rollback costs two requests at most for each read in flight', TIMEOUT, async () => {
    await withHeld(FLAT, async (file, server, release) => {
      const keys = DEPARTURES.slice(200).map(({ parts }) => parts);
      const reading = file.prefetch(keys);
      await tick(100);
      server.offer = null;
      release();
      await reading;
      assert.ok(ofKind(server, 'slice').length <= 2 * 16, `${ofKind(server, 'slice').length} lost`);
      assert.equal(file.stats.fallback, 'status');
      server.requests.length = 0;
      for (const key of keys) assert.ok(await file.get(key));
      assert.equal(ofKind(server, 'slice').length, 0);
    }, { parallel: 16, prefetchBudgetBytes: 2 ** 22 });
  });

  test('a read in flight ends on the slices it began with', TIMEOUT, async () => {
    const blocks = [blockWith(1), 75];
    const numbers = blocks.map((block) => slicesOf(FLAT, FLAT_BLOCKS[block]).numbers);
    await withOpen(FLAT, async (file, server) => {
      let release;
      const held = new Promise((resolve) => (release = resolve));
      server.lie = (answer, n) => (numbers[0].includes(n) ? SLICE_LIES.notFound[1]() : { ...answer, after: held });
      const second = file.get(departureIn(blocks[1]).parts);
      assert.ok(await file.get(departureIn(blocks[0]).parts));
      assert.equal(file.stats.transport, 'ranges');
      release();
      assert.ok(await second);
      assert.equal(ofKind(server, 'range').length, 1, 'only the refused one');
    });
  });
});

describe('failures that are no reason for a fallback', () => {
  test('a lost connection is HTTP without a status; the file stays on slices', TIMEOUT, async () => {
    await withOpen(FLAT, async (file, server) => {
      server.lie = () => ({ drop: true });
      await assert.rejects(file.get(departureIn(60).parts), { code: 'HTTP', status: null });
      assert.equal(ofKind(server, 'range').length, 0);
      server.lie = null;
      assert.ok(await file.get(departureIn(60).parts));
      assert.deepEqual([file.stats.transport, file.stats.fallback], ['slices', null]);
    });
  });

  test('an abort ends both slices; the next call reads slices again', TIMEOUT, async () => {
    await withHeld(FLAT, async (file, server, release) => {
      const controller = new AbortController();
      const { parts } = departureIn(blockWith(2));
      const call = assert.rejects(file.get(parts, { signal: controller.signal }), aborted);
      await until(() => server.requests.length === 2);
      controller.abort();
      await call;
      await until(() => server.closed === 2);
      assert.equal(file.stats.aborted, 2);
      release();
      assert.ok(await file.get(parts));
      assert.deepEqual([ofKind(server, 'range').length, file.stats.fallback], [0, null]);
    });
  });

  test('of two callers of one block, one may leave: the slices are asked once', TIMEOUT, async () => {
    await withHeld(FLAT, async (file, server, release) => {
      const controller = new AbortController();
      const { parts, payload } = departureIn(blockWith(2));
      const first = assert.rejects(file.get(parts, { signal: controller.signal }), aborted);
      const second = file.get(parts);
      await until(() => server.requests.length === 2);
      controller.abort();
      await first;
      release();
      assert.deepEqual(Buffer.from(await second), payload);
      assert.deepEqual([server.requests.length, server.closed, file.stats.aborted], [2, 0, 0]);
    });
  });

  test('one may leave a read that falls back, too', TIMEOUT, async () => {
    await withHeld(FLAT, async (file, server, release) => {
      server.lie = SLICE_LIES.notFound[1];
      const controller = new AbortController();
      const { parts, payload } = departureIn(blockWith(2));
      const first = assert.rejects(file.get(parts, { signal: controller.signal }), aborted);
      const second = file.get(parts);
      await until(() => server.requests.length === 2);
      controller.abort();
      await first;
      release();
      assert.deepEqual(Buffer.from(await second), payload);
      assert.equal(ofKind(server, 'range').length, 1);
    });
  });

  test('a row that is wrong in a block that is whole is DAMAGED, without another read', TIMEOUT, async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ id: String(i), name: noise(i, 300).toString('hex') }));
    rows.sort((a, b) => (a.name < b.name ? -1 : 1));
    const records = rowRecords(NAMES_META, rows);
    records[299] = { key: records[299].key, payload: records[298].payload };
    await withOpen(buildFile({ meta: NAMES_META, blocks: chunks(records, 4) }), async (file, server) => {
      const { name, id } = rows[299];
      await assert.rejects(file.get([name, id]), { code: 'DAMAGED' });
      assert.equal(ofKind(server, 'range').length, 0);
      assert.deepEqual([file.stats.transport, file.stats.fallback], ['slices', null]);
    });
  });

  test('stated limit: a whole block with other contents is not found out', TIMEOUT, async () => {
    const changed = (good, index, inflated) => {
      const out = Buffer.from(inflated);
      [out[out.length - 1], out[out.length - 2]] = [out[out.length - 2], out[out.length - 1]];
      return index === 77 ? member(out) : good;
    };
    const other = flatTimetableFile({ tamper: { block: changed } });
    assert.equal(other.length, FLAT.length);
    await withOpen(FLAT, async (file, server) => {
      server.lie = (answer, n) => ({ ...answer, body: other.subarray(n * SLICE, (n + 1) * SLICE) });
      const { parts, payload } = DEPARTURES.at(-1);
      assert.notDeepEqual(Buffer.from(await file.get(parts)), payload);
      assert.equal(file.stats.fallback, null);
    });
  });
});

describe('budgets with slices', () => {
  /** What a prefetch of one block asked for, under a budget of bytes. */
  async function prefetched(block, prefetchBudgetBytes) {
    return withOpen(FLAT, async (file, server) => {
      await file.prefetch([departureIn(block).parts]);
      return server.requests.map(({ kind }) => kind);
    }, { prefetchBudgetBytes });
  }

  test('prefetch: slices and their allowance to the byte, else the range, else nothing', TIMEOUT, async () => {
    for (const count of [1, 2]) {
      const block = blockWith(count);
      const { size } = FLAT_BLOCKS[block];
      const plan = count * SLICE + size;
      assert.deepEqual(await prefetched(block, plan), Array(count).fill('slice'));
      assert.deepEqual(await prefetched(block, plan - 1), ['range']);
      assert.deepEqual(await prefetched(block, size), ['range']);
      assert.deepEqual(await prefetched(block, size - 1), []);
    }
  });

  /** How a page read its second block, under this budget: 'slice', 'range', or undefined when it did not. */
  async function secondRead(block, budget) {
    return withOpen(FLAT, async (file, server) => {
      const page = await file.scan({ from: departureIn(block).parts, limit: 2 * PER_BLOCK, budget });
      assert.ok(server.requests.length <= budget.requests);
      assert.ok(bytesAsked(server, server.requests) <= budget.bytes);
      assert.equal(server.requests[0].kind, 'range', 'the first record');
      const second = server.requests.slice(1);
      assert.equal(page.rows.length, second.length === 0 ? PER_BLOCK : 2 * PER_BLOCK);
      return second[0]?.kind;
    });
  }

  test('a page: its first record by range, then slices and their allowance, to the last byte', TIMEOUT, async () => {
    const block = blockWith(1);
    const spent = FLAT_BLOCKS[block].size;
    const { size } = FLAT_BLOCKS[block + 1];
    const next = slicesOf(FLAT, FLAT_BLOCKS[block + 1]);
    const kindAt = (bytes) => secondRead(block, { requests: 100, bytes });
    assert.equal(await kindAt(spent + next.bytes + size), 'slice');
    assert.equal(await kindAt(spent + next.bytes + size - 1), 'range');
    assert.equal(await kindAt(spent + size), 'range');
    assert.equal(await kindAt(spent + size - 1), undefined);
    const kindIn = (requests) => secondRead(block, { requests, bytes: 2 ** 20 });
    assert.equal(await kindIn(1 + next.requests + 1), 'slice');
    assert.equal(await kindIn(1 + next.requests), 'range');
    assert.equal(await kindIn(2), 'range');
  });

  test('a page: the allowance of an accepted read is free again for the next', TIMEOUT, async () => {
    const block = blockWith(1);
    const [first, second, third] = FLAT_BLOCKS.slice(block, block + 3);
    const bytes = first.size + slicesOf(FLAT, second).bytes + slicesOf(FLAT, third).bytes + third.size;
    const kindsAt = (limit) =>
      withOpen(FLAT, async (file, server) => {
        await file.scan({ from: departureIn(block).parts, limit: 3 * PER_BLOCK, budget: { bytes: limit } });
        return server.requests.map(({ kind }) => kind);
      });
    const slices = slicesOf(FLAT, second).requests;
    assert.deepEqual(await kindsAt(bytes), ['range', ...Array(slices + slicesOf(FLAT, third).requests).fill('slice')]);
    assert.deepEqual(await kindsAt(bytes - 1), ['range', ...Array(slices).fill('slice'), 'range']);
  });

  test('a page that starts between two index pages passes its budget no further than by ranges', TIMEOUT, async () => {
    const bytes = hashesFile();
    const pages = await partsOf(bytes);
    const isBehindOpening = ({ offset, size }) => offset + size > 4 * SLICE;
    const before = pages.findIndex((page) => isBehindOpening(page) && slicesOf(bytes, page).requests === 2);
    const from = Uint8Array.from(HASHES[(before + 1) * 100 - 1]);
    from[31] += 1;
    const asked = (slices, budget) =>
      withOpen(bytes, async (file, server) => {
        server.lie = SLICE_LIES.damaged[1];
        const page = await file.scan({ from: [from], budget });
        assert.deepEqual(Buffer.from(page.rows[0]), HASHES[(before + 1) * 100].subarray(0, 8));
        await tick(50);
        return [server.requests.length, bytesAsked(server, server.requests)];
      }, { slices });
    const firstRecord = (await asked(false, { requests: 0 }))[1];
    assert.equal((await asked(false, { requests: 0 }))[0], 4);
    for (const requests of [0, 3, 4, 5, 8]) {
      const [used] = await asked(true, { requests });
      assert.ok(used <= Math.max(4, requests), `${used} requests against ${requests}`);
    }
    for (const limit of [0, firstRecord - 1, firstRecord, firstRecord + 20_000, 90_000]) {
      const [, used] = await asked(true, { bytes: limit });
      assert.ok(used <= Math.max(firstRecord, limit), `${used} bytes against ${limit}`);
    }
  });

  test('a page without a budget reads its first record with ranges, as before', TIMEOUT, async () => {
    await withOpen(hashesFile(), async (file, server) => {
      const page = await file.scan({ from: [HASHES.at(-1)], budget: { requests: 0, bytes: 0 } });
      assert.equal(page.rows.length, 1);
      assert.deepEqual(server.requests.map(({ kind }) => kind), ['range', 'range']);
    });
  });

  test('no page passes its limits, whatever the slices answer', TIMEOUT, async () => {
    const lies = [null, ...Object.values(SLICE_LIES).map(([, lie]) => lie)];
    const budgets = [{ requests: 4 }, { requests: 5 }, { requests: 8 }, { bytes: 60_000 }, { bytes: 90_001 }];
    for (const bytes of [FLAT, timetableFile()]) {
      for (const lie of lies) {
        for (const given of budgets) {
          await withOpen(bytes, async (file, server) => {
            server.lie = lie;
            const budget = { requests: 8, bytes: 2 ** 20, ...given };
            const page = await file.prefix(['stop-2'], { budget });
            assert.ok(page.rows.length > 0);
            if (lie === SLICE_LIES.damaged[1]) await tick(30);
            assert.ok(server.requests.length <= budget.requests, `${server.requests.length} requests`);
            assert.ok(bytesAsked(server, server.requests) <= budget.bytes);
            assert.ok(file.stats.bytes - 65_536 <= budget.bytes);
          });
        }
      }
    }
  });

  test('no prefetch passes its limit, whatever the slices answer', TIMEOUT, async () => {
    for (const [, lie] of [[null, null], ...Object.values(SLICE_LIES)]) {
      for (const prefetchBudgetBytes of [20_000, 45_000, 130_000, 262_144]) {
        await withOpen(FLAT, async (file, server) => {
          server.lie = lie;
          await file.prefetch({ from: ['stop-2'] });
          if (lie === SLICE_LIES.damaged[1]) await tick(50);
          const asked = bytesAsked(server, server.requests);
          assert.ok(asked > 0 && asked <= prefetchBudgetBytes, `${asked} of ${prefetchBudgetBytes}`);
        }, { prefetchBudgetBytes, parallel: 16 });
      }
    }
  });

  test('damaged slices are asked again only when the budget has room for them', TIMEOUT, async () => {
    const block = blockWith(1);
    const { size } = FLAT_BLOCKS[block];
    for (const [extra, reloads] of [[SLICE, 1], [SLICE - 1, 0]]) {
      await withOpen(FLAT, async (file, server) => {
        server.lie = SLICE_LIES.damaged[1];
        await file.prefetch([departureIn(block).parts]);
        await tick(50);
        assert.equal(ofKind(server, 'range').length, 1);
        assert.equal(ofKind(server, 'slice').filter(({ isReload }) => isReload).length, reloads);
      }, { prefetchBudgetBytes: SLICE + size + extra });
    }
  });

  test('prefetch with 16 in parallel has 16 reads and at most 32 slices open', TIMEOUT, async () => {
    await withHeld(FLAT, async (file, server, release) => {
      const blocks = Array.from({ length: 40 }, (_, i) => 30 + i);
      const expected = blocks.slice(0, 16).flatMap((block) => slicesOf(FLAT, FLAT_BLOCKS[block]).numbers);
      const reading = file.prefetch(blocks.map((block) => departureIn(block).parts));
      await until(() => server.requests.length === expected.length);
      await tick(50);
      assert.deepEqual(numbersOf(server), expected.sort((a, b) => a - b));
      release();
      await reading;
      assert.ok(server.peak <= 32, `${server.peak} at once`);
      assert.equal(ofKind(server, 'range').length, 0);
      server.requests.length = 0;
      for (const block of blocks) assert.ok(await file.get(departureIn(block).parts));
      assert.equal(server.requests.length, 0);
    }, { parallel: 16, prefetchBudgetBytes: 2 ** 22 });
  });
});

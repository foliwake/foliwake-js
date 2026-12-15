// The indexed file reader against servers and files that break the rules: every wrong answer and every damaged part
// is refused with its code, the body of a wrong answer is not read to its end, and nothing is guessed.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { openIndexedFile } from '@foliwake/client/indexed-file';

import {
  flatTimetableFile,
  NAME_ROWS,
  NAMES_META,
  namesFile,
  timetableFile,
} from './helpers/indexed-file-fixtures.js';
import { buildFile, bytesRecord, member, rowRecords } from './helpers/indexed-file-writer.js';
import { MISBEHAVIOUR, withServer } from './helpers/range-server.js';

const TIMEOUT = { timeout: 30_000 };
const FAR = ['stop-2', 2, 600];
const refusal = (code, status = null) => ({ name: 'IndexedFileError', code, status });

/** What each misbehaviour gives when the file is opened, and when a block is read later. */
const ANSWERS = {
  ignoresRange: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  wrongStatus: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  laterStart: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  noContentRange: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  // It states another size too, which is what a later read notices first.
  shiftedRange: ['RANGE_NOT_SUPPORTED', 'FILE_CHANGED'],
  unknownTotal: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  otherTotal: ['DAMAGED', 'FILE_CHANGED'],
  reversedRange: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  rangePastTotal: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  otherLength: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  contentEncoding: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  shortBody: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  emptyBody: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  longBody: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  endlessBody: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  noContent: ['RANGE_NOT_SUPPORTED', 'RANGE_NOT_SUPPORTED'],
  notFound: ['HTTP', 'HTTP', 404],
  brokenServer: ['HTTP', 'HTTP', 503],
  dropsConnection: ['HTTP', 'HTTP'],
  redirects: ['HTTP', 'HTTP', { atOpen: 404, later: 302 }],
};

describe('servers that answer ranges wrongly', () => {
  test('every misbehaviour of the test server is covered', () => {
    assert.deepEqual(Object.keys(ANSWERS).sort(), Object.keys(MISBEHAVIOUR).sort());
  });

  for (const [name, [atOpen, later, status = null]] of Object.entries(ANSWERS)) {
    const statuses = typeof status === 'object' ? { ...status } : { atOpen: status, later: status };
    test(`${name}: ${atOpen} at the opening, ${later} at a later read`, TIMEOUT, async () => {
      const pages = new Map([['/elsewhere.fwix', { status: 404, headers: {}, body: 'no' }]]);
      await withServer(timetableFile(), async (server) => {
        server.misbehaviour = MISBEHAVIOUR[name];
        await assert.rejects(openIndexedFile(server.url), refusal(atOpen, statuses.atOpen));
        server.requests.length = 0;
        server.goodRequests = 1;
        const file = await openIndexedFile(server.url);
        await assert.rejects(file.get(FAR), refusal(later, statuses.later));
        await assert.rejects(file.scan({ from: FAR }), refusal(later, statuses.later));
        server.misbehaviour = null;
        assert.ok(await file.get(FAR), 'the file can be read again when the server is well');
      }, pages);
    });
  }

  test('a body without an end is left at once, not downloaded', TIMEOUT, async () => {
    await withServer(timetableFile(), async (server) => {
      server.misbehaviour = MISBEHAVIOUR.endlessBody;
      await assert.rejects(openIndexedFile(server.url), refusal('RANGE_NOT_SUPPORTED'));
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(server.closed, 1, 'the connection is closed');
      assert.ok(server.endlessBytes < 64 << 20, `${server.endlessBytes} bytes sent`);
    });
  });

  test('a whole answer to a range is not read', TIMEOUT, async () => {
    await withServer(timetableFile(), async (server) => {
      const file = await openIndexedFile(server.url);
      const { bytes } = file.stats;
      server.misbehaviour = MISBEHAVIOUR.ignoresRange;
      await assert.rejects(file.get(FAR), refusal('RANGE_NOT_SUPPORTED'));
      assert.equal(file.stats.bytes, bytes);
    });
  });
});

/** Two files that differ only in the payloads behind their opening: the same size, index and first 64 KiB. */
function twoVersions() {
  const old = flatTimetableFile();
  const block = (good, index, inflated) => (index < 60 ? good : swapped(inflated));
  const other = flatTimetableFile({ tamper: { block } });
  assert.equal(old.length, other.length);
  assert.deepEqual(old.subarray(0, 65_536), other.subarray(0, 65_536));
  return [old, other];
}

/** The last two payload bytes of a block, swapped: another valid block of the same compressed size. */
function swapped(inflated) {
  const out = Buffer.from(inflated);
  [out[out.length - 1], out[out.length - 2]] = [out[out.length - 2], out[out.length - 1]];
  return member(out);
}

describe('a file that changes behind its address', () => {
  const LAST = ['Ω', 4_294_967_295, 1140];

  test('another ETag, a missing one and a weak one are FILE_CHANGED', TIMEOUT, async () => {
    const [old, other] = twoVersions();
    await withServer(old, async (server) => {
      server.etag = '"one"';
      const file = await openIndexedFile(server.url);
      server.file = other;
      for (const etag of ['"two"', null, 'W/"one"']) {
        server.etag = etag;
        await assert.rejects(file.get(LAST), refusal('FILE_CHANGED'));
      }
      server.file = old;
      server.etag = '"one"';
      assert.ok(await file.get(LAST), 'the opened version is read on when it is there again');
    });
  });

  test('a shorter file is FILE_CHANGED, also when the range now lies behind its end (416)', TIMEOUT, async () => {
    await withServer(flatTimetableFile(), async (server) => {
      const file = await openIndexedFile(server.url);
      for (const length of [server.file.length - 1, 100_000]) {
        server.file = server.file.subarray(0, length);
        await assert.rejects(file.get(LAST), refusal('FILE_CHANGED'));
      }
    });
  });

  test('a weak ETag or none is no promise: the size alone is compared', TIMEOUT, async () => {
    await withServer(flatTimetableFile(), async (server) => {
      server.etag = 'W/"one"';
      const file = await openIndexedFile(server.url);
      server.etag = 'W/"two"';
      assert.ok(await file.get(LAST));
    });
  });

  test('a redirect is followed at the opening; later reads go to the address it led to', TIMEOUT, async () => {
    const pages = new Map([['/latest.fwix', { status: 302, headers: { Location: '/data.fwix' }, body: '' }]]);
    await withServer(flatTimetableFile(), async (server) => {
      const file = await openIndexedFile(`${server.origin}/latest.fwix`);
      pages.set('/latest.fwix', { status: 404, headers: {}, body: '' });
      assert.ok(await file.get(LAST));
    }, pages);
  });

  test('a 416 at the opening (an empty file) is HTTP 416; a relative address needs a page', TIMEOUT, async () => {
    await withServer(Buffer.alloc(0), async (server) => {
      await assert.rejects(openIndexedFile(server.url), refusal('HTTP', 416));
    });
    await assert.rejects(openIndexedFile('/data.fwix'), refusal('INVALID_ARGUMENT'));
  });
});

/** A row whose text is a long run of marks in the wrong order: not NFC, and slow to normalize. */
function markedRow(marks) {
  const [first] = rowRecords(NAMES_META, [{ name: 'x', id: '1' }]);
  const payload = Buffer.from(JSON.stringify({ id: '1', name: `x${marks}` }));
  return buildFile({ meta: NAMES_META, blocks: [[{ key: first.key, payload }]] });
}

describe('text that is slow to normalize', () => {
  test('256 KiB of disordered marks in a payload are refused at once', TIMEOUT, async () => {
    const marks = '\u0301\u0323'.repeat(65_536);
    await withServer(markedRow(marks), async (server) => {
      const file = await openIndexedFile(server.url);
      const start = performance.now();
      await assert.rejects(file.get(['x', '1']), { code: 'DAMAGED', message: /not in NFC/ });
      const took = performance.now() - start;
      assert.ok(took < 3000, `${Math.round(took)} ms`);
    });
  });
});

describe('whole mode', () => {
  test('one plain GET, then every call from memory', TIMEOUT, async () => {
    await withServer(timetableFile(), async (server) => {
      server.servesWhole = true;
      const file = await openIndexedFile(server.url, { whole: true });
      assert.ok(await file.get(FAR));
      const page = await file.scan({ limit: 10_000, budget: { requests: 0, bytes: 0 } });
      assert.deepEqual([page.rows.length, page.complete], [540, true]);
      await file.prefetch([FAR]);
      assert.deepEqual(server.requests, [null]);
      assert.deepEqual([file.stats.requests, file.stats.bytes], [1, server.file.length]);
    });
  });

  test('a file over maxWholeBytes is refused by its length, or by the count without one', TIMEOUT, async () => {
    await withServer(timetableFile(), async (server) => {
      server.servesWhole = true;
      const { length } = server.file;
      const open = (maxWholeBytes) => openIndexedFile(server.url, { whole: true, maxWholeBytes });
      for (const headers of [{}, { 'Content-Length': String(length) }]) {
        server.wholeHeaders = headers;
        await assert.rejects(open(length - 1), refusal('TOO_LARGE'));
        assert.ok(await open(length));
      }
      // The stated length alone is enough: the rest of this body never comes.
      server.wholeHeaders = { 'Content-Length': String(length + 1) };
      await assert.rejects(open(length), refusal('TOO_LARGE'));
    });
  });

  test('a host that serves the file by ranges only answers 403', TIMEOUT, async () => {
    await withServer(timetableFile(), async (server) => {
      await assert.rejects(openIndexedFile(server.url, { whole: true }), refusal('HTTP', 403));
    });
  });
});

/** Replaces one block of the flat timetable (the last, far behind the opening). */
const withBlock = (change) =>
  flatTimetableFile({ tamper: { block: (good, index, inflated) => (index === 77 ? change(good, inflated) : good) } });

function flipped(bytes, at) {
  const out = Buffer.from(bytes);
  out[at < 0 ? out.length + at : at] ^= 1;
  return out;
}

/** A row file whose second row says another id than its key. */
function lyingRows() {
  const records = rowRecords(NAMES_META, NAME_ROWS);
  records[1] = { key: records[1].key, payload: records[3].payload };
  return buildFile({ meta: NAMES_META, blocks: [records] });
}

describe('damaged and hostile files', () => {
  const damage = {
    'a wrong CRC': (good, inflated) => member(inflated, { crc: 1 }),
    'a stated size over 1 MiB': (good, inflated) => member(inflated, { size: 1_048_577 }),
    'a stated size of 4 GiB': (good, inflated) => member(inflated, { size: 0xffffffff }),
    'more bytes than stated (a deflate bomb)': () => member(Buffer.alloc(64 << 20), { size: 1_048_576 }),
    'fewer bytes than stated': (good, inflated) => member(inflated, { size: inflated.length + 1 }),
    'another gzip header': (good) => flipped(good, 8),
    'a broken deflate stream': (good) => flipped(good, 10),
    'a second member': (good) => Buffer.concat([good, member(Buffer.from('x'))]),
    'a block of another place': (good, inflated) => member(flipped(inflated, 2)),
    'a record cut off': (good, inflated) => member(inflated.subarray(0, -1)),
  };
  for (const [name, change] of Object.entries(damage)) {
    test(`${name} is DAMAGED, and the rest of the file stays readable`, TIMEOUT, async () => {
      await withServer(withBlock(change), async (server) => {
        const file = await openIndexedFile(server.url);
        await assert.rejects(file.get(['Ω', 4_294_967_295, 1140]), refusal('DAMAGED'));
        await assert.rejects(file.prefix(['Ω', 4_294_967_295]), refusal('DAMAGED'));
        assert.ok(await file.get(FAR));
      });
    });
  }

  test('a block that really inflates past 1 MiB is refused, though its records are whole', TIMEOUT, async () => {
    const meta = { key: [{ name: 'n', type: 'u32' }], payload: 'bytes', tag: 'large/1' };
    const records = [1, 2].map((n) => bytesRecord(meta, [n], Buffer.alloc(600_000)));
    await withServer(buildFile({ meta, blocks: [records] }), async (server) => {
      const file = await openIndexedFile(server.url);
      await assert.rejects(file.get([1]), refusal('DAMAGED'));
    });
  });

  test('a damaged header, meta or root index is refused at the opening', TIMEOUT, async () => {
    const good = timetableFile();
    const metaBytes = good.readUInt32LE(24);
    const cases = [
      [flipped(good, 0), 'NOT_FWIX'],
      [Buffer.from('<!doctype html><title>Sign in</title>'), 'NOT_FWIX'],
      [flipped(good, 8), 'UNSUPPORTED_VERSION'],
      [flipped(good, 40), 'DAMAGED'],
      [flipped(good, 96), 'DAMAGED'],
      [flipped(good, 96 + metaBytes + 12), 'DAMAGED'],
      [good.subarray(0, -1), 'DAMAGED'],
      [Buffer.concat([good, Buffer.alloc(1)]), 'DAMAGED'],
    ];
    for (const [bytes, code] of cases) {
      await withServer(bytes, async (server) => {
        server.servesWhole = true;
        for (const options of [{}, { whole: true }]) {
          await assert.rejects(openIndexedFile(server.url, options), refusal(code));
        }
      });
    }
  });

  test('a row that does not belong to its key is DAMAGED; the message names no value', TIMEOUT, async () => {
    await withServer(lyingRows(), async (server) => {
      const file = await openIndexedFile(server.url);
      assert.deepEqual(await file.get(['ike', '1']), NAME_ROWS[0]);
      await assert.rejects(file.get(['ikea', '2']), (error) => {
        assert.equal(error.code, 'DAMAGED');
        assert.doesNotMatch(error.message, /ike/);
        return true;
      });
    });
  });

  test('a tag the caller does not accept is INCOMPATIBLE_TAG', TIMEOUT, async () => {
    await withServer(namesFile(), async (server) => {
      await assert.rejects(openIndexedFile(server.url, { accept: ['names/2'] }), refusal('INCOMPATIBLE_TAG'));
      assert.ok(await openIndexedFile(server.url, { accept: ['names/2', 'names/1'] }));
    });
  });
});

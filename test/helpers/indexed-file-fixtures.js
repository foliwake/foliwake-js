// The files the indexed file reader's tests read: large enough that most blocks lie behind the first 64 KiB.
import { createHash } from 'node:crypto';

import { buildFile, bytesRecord, chunks, rowRecords } from './indexed-file-writer.js';

/** Bytes that do not compress, the same on every run. */
export function noise(seed, length) {
  const parts = [];
  for (let i = 0; i * 32 < length; i += 1) parts.push(createHash('sha256').update(`${seed} ${i}`).digest());
  return Buffer.concat(parts).subarray(0, length);
}

export const TIMETABLE_META = {
  key: [
    { name: 'stop', type: 'string' },
    { name: 'day', type: 'u32' },
    { name: 'time', type: 'u32' },
  ],
  payload: 'bytes',
  tag: 'timetable/1',
};

const STOPS = ['a', 'a\u0000b', 'ab', 'stop-1', 'stop-12', 'stop-123', 'stop-2', 'ÿ', 'Ω'];

/** Departures in key order: `{ parts, payload }`, 9 stops × 3 days × 20 times. */
export const DEPARTURES = STOPS.flatMap((stop) =>
  [1, 2, 4_294_967_295].flatMap((day) =>
    Array.from({ length: 20 }, (_, i) => {
      const parts = [stop, day, i * 60];
      return { parts, payload: noise(parts.join('/'), 800) };
    }),
  ),
);

/** 540 records of 800 incompressible bytes, 7 to a block, 5 blocks to a leaf page: about 430 KB, two levels. */
export function timetableFile(options = {}) {
  const records = DEPARTURES.map(({ parts, payload }) => bytesRecord(TIMETABLE_META, parts, payload));
  return buildFile({ meta: TIMETABLE_META, blocks: chunks(records, 7), leafBlocks: 5, ...options });
}

/** The same records in a file of one level. */
export const flatTimetableFile = (options = {}) => timetableFile({ leafBlocks: null, ...options });

export const NAMES_META = {
  key: [
    { name: 'name', type: 'string' },
    { name: 'id', type: 'string' },
  ],
  payload: 'row-json/1',
  columns: [
    { name: 'name', type: 'string' },
    { name: 'id', type: 'string' },
  ],
  tag: 'names/1',
};

export const NAME_ROWS = [
  { name: 'ike', id: '1' },
  { name: 'ikea', id: '2' },
  { name: 'ikea', id: '3' },
  { name: 'ikeb', id: '4' },
  { name: 'il', id: '5' },
];

export const namesFile = () => buildFile({ meta: NAMES_META, blocks: chunks(rowRecords(NAMES_META, NAME_ROWS), 2) });

const WORDS_META = { ...NAMES_META, key: [{ name: 'id', type: 'string' }], columns: [{ name: 'id', type: 'string' }] };
export const WORDS = ['ike', 'ikea', 'ikeb', 'il'];

/** A file whose key is one string part: stored without an end mark. */
export function wordsFile() {
  const records = rowRecords(WORDS_META, WORDS.map((id) => ({ id })));
  return buildFile({ meta: WORDS_META, blocks: chunks(records, 2) });
}

const HASHES_META = { key: [{ name: 'hash', type: 'bytes', width: 32 }], payload: 'bytes', tag: 'hashes/1' };

/** 2 500 records with random 32-byte keys, in key order. */
export const HASHES = Array.from({ length: 2500 }, (_, i) => noise(`key ${i}`, 32)).sort(Buffer.compare);

/** One record per block, 100 blocks to a leaf page: the leaf pages alone are larger than the first 64 KiB. */
export function hashesFile() {
  const records = HASHES.map((hash) => bytesRecord(HASHES_META, [hash], hash.subarray(0, 8)));
  return buildFile({ meta: HASHES_META, blocks: chunks(records, 1), leafBlocks: 100 });
}

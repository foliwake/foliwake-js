// Small indexed files for the reader's tests, with the block and page layout a test asks for (and, through `tamper`,
// with damage the format's own writer would never produce). Every encoding is the format code the client ships;
// the compressor is Node's, which the format allows.
import { deflateRawSync } from 'node:zlib';

import { crc32 } from '../../packages/client/dist/indexed-file/format/crc32.js';
import { encodeHeader } from '../../packages/client/dist/indexed-file/format/header.js';
import {
  encodeBlockEntry,
  encodeLeafEntry,
  encodePage,
} from '../../packages/client/dist/indexed-file/format/index-pages.js';
import { encodeKey } from '../../packages/client/dist/indexed-file/format/keys.js';
import { keyWidth, metaBytes } from '../../packages/client/dist/indexed-file/format/meta.js';
import { encodeRecord } from '../../packages/client/dist/indexed-file/format/records.js';
import { encodeRow, rowKey } from '../../packages/client/dist/indexed-file/format/rows.js';

const GZIP_HEADER = Buffer.from('1f8b08000000000000ff', 'hex');
const sum = (list, pick) => list.reduce((total, item) => total + pick(item), 0);

/** One gzip member as the format wants it; `size` and `crc` may be wrong on purpose. */
export function member(bytes, { size = bytes.length, crc = crc32(bytes) } = {}) {
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(crc, 0);
  trailer.writeUInt32LE(size, 4);
  return Buffer.concat([GZIP_HEADER, deflateRawSync(bytes), trailer]);
}

/** Splits a list into parts of `size` items. */
export function chunks(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** The records of rows, in the order given (the caller sorts them by key). */
export function rowRecords(meta, rows) {
  return rows.map((row) => ({ key: rowKey(meta.key, row), payload: encodeRow(meta, row) }));
}

/** A record of a `bytes` file. */
export function bytesRecord(meta, parts, payload) {
  return { key: encodeKey(meta.key, parts), payload };
}

function leafOf(blocks, width) {
  const page = member(encodePage(blocks.map((block) => encodeBlockEntry(block, width))));
  return { key: blocks[0].key, size: page.length, blocks: blocks.length, bytes: sum(blocks, (b) => b.size), page };
}

/**
 * A file of `blocks` (lists of records). `leafBlocks`: blocks per leaf page, which makes two levels. `tamper.block`
 * may replace the member of a block: `(member, index, inflated) => member`.
 */
export function buildFile({ meta, blocks, leafBlocks = null, blockSize = 4096, tamper = {} }) {
  const full = { format: 'fwix/2', writer: 'fwix-writer/1', ...meta };
  const width = keyWidth(full.key);
  const placed = blocks.map((records, index) => {
    const inflated = Buffer.concat(records.map((record) => encodeRecord(record, width)));
    const bytes = tamper.block?.(member(inflated), index, inflated) ?? member(inflated);
    return { key: records[0].key, size: bytes.length, bytes };
  });
  const leaves = leafBlocks === null ? [] : chunks(placed, leafBlocks).map((part) => leafOf(part, width));
  const entries =
    leafBlocks === null
      ? placed.map((block) => encodeBlockEntry(block, width))
      : leaves.map((leaf) => encodeLeafEntry(leaf, width));
  const metaSection = metaBytes(full);
  const root = member(encodePage(entries));
  const records = blocks.flat();
  const header = encodeHeader({
    keyWidth: width,
    levels: leafBlocks === null ? 1 : 2,
    blockSize,
    metaBytes: metaSection.length,
    rootBytes: root.length,
    leafBytes: sum(leaves, (leaf) => leaf.size),
    dataBytes: sum(placed, (block) => block.size),
    recordCount: records.length,
    blockCount: blocks.length,
    leafCount: leaves.length,
    longestKey: Math.max(0, ...records.map((record) => record.key.length)),
    fileSize: 96 + metaSection.length + root.length + sum([...leaves, ...placed], (part) => part.size),
    metaCrc: crc32(metaSection),
  });
  return Buffer.concat([header, metaSection, root, ...leaves.map((leaf) => leaf.page), ...placed.map((b) => b.bytes)]);
}

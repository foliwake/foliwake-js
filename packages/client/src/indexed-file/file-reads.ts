// The checked parts of one open file: its index pages and blocks, from memory or with one bounded range each. Every
// parse and check is the format's own code (format/).
import { BlockCache } from './block-cache.js';
import { IndexedFileError } from './errors.js';
import { OPEN_WINDOW } from './format/constants.js';
import { childInterval } from './format/index-pages.js';
import { type Interval, WHOLE } from './format/interval.js';
import { compareBytes } from './format/keys.js';
import { type OpenedFile, openFile, type Placed, readBlock, readLeaf } from './format/open.js';
import type { FileRecord } from './format/records.js';
import { type Counters, fetchRange, fetchWhole } from './http.js';
import { SharedReads } from './shared-reads.js';

/** A part of the file: where it is, its first key and the keys it may hold. */
export interface Span {
  key: Uint8Array;
  offset: number;
  size: number;
  interval: Interval;
  /** Its place, for messages. */
  where: string;
}

/** A list of blocks that is loaded as one: a leaf page, or the root itself in a file of one level. */
export interface BlockList {
  key: Uint8Array;
  /** The leaf page to read; null when the blocks are known from the root. */
  page: { span: Span; index: number } | null;
}

export interface ReadLimits {
  cacheBlocks: number;
  cacheBytes: number;
}

/** The first bytes of the file (all of it in whole mode), and how large the file is. */
interface Head {
  bytes: Uint8Array;
  size: number;
}

/** What a parsed entry keeps besides its bytes: its objects and views (a generous estimate). */
const ENTRY_OVERHEAD = 192;

/** The index of the last item whose key is at or below `key`, or −1. */
export function lastAtOrBelow(items: readonly { key: Uint8Array }[], key: Uint8Array): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (compareBytes(items[middle]!.key, key) <= 0) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

function spansOf(entries: Placed<{ key: Uint8Array; size: number }>[], parent: Interval, name: string): Span[] {
  const keys = entries.map(({ entry }) => entry.key);
  return entries.map(({ entry, offset }, i) => ({
    key: entry.key,
    offset,
    size: entry.size,
    interval: childInterval(keys, i, parent),
    where: `${name} ${i}`,
  }));
}

export class FileReads {
  /** The file's block lists, in key order. */
  readonly lists: readonly BlockList[];
  private readonly rootBlocks: Span[];
  private readonly cache: BlockCache;
  private readonly shared = new SharedReads();

  private constructor(
    private readonly url: string,
    private readonly head: Head,
    readonly opened: OpenedFile,
    readonly counters: Counters,
    limits: ReadLimits,
  ) {
    this.cache = new BlockCache(limits.cacheBlocks, limits.cacheBytes);
    this.rootBlocks = spansOf(opened.blocks, WHOLE, 'block');
    const leaves = spansOf(opened.leaves, WHOLE, 'leaf page');
    this.lists =
      opened.header.levels === 2
        ? leaves.map((span, index) => ({ key: span.key, page: { span, index } }))
        : this.rootBlocks.slice(0, 1).map(({ key }) => ({ key, page: null }));
  }

  /** Opens a file with one request: its first 64 KiB, or all of it when `wholeBytes` is given. */
  static async open(
    url: string,
    options: { signal?: AbortSignal; accept?: readonly string[]; wholeBytes: number | null },
    limits: ReadLimits,
  ): Promise<FileReads> {
    const counters: Counters = { requests: 0, bytes: 0, cacheHits: 0, aborted: 0 };
    const context = { url, counters, signal: options.signal };
    const head = await readHead(context, options.wholeBytes);
    const read = async (at: number, length: number) => head.bytes.subarray(at, at + length);
    const source = { size: head.size, read };
    const opened = await openFile(source, options.accept === undefined ? {} : { accept: options.accept });
    return new FileReads(url, head, opened, counters, limits);
  }

  /** True when `span` can be had without a request. */
  isAtHand(span: Span): boolean {
    return span.offset + span.size <= this.head.bytes.length || this.cache.has(span.offset);
  }

  /** The blocks of a list. */
  async blocks(list: BlockList, signal: AbortSignal | undefined): Promise<readonly Span[]> {
    if (list.page === null) return this.rootBlocks;
    const { span, index } = list.page;
    return this.load(span, signal, async (opened) => {
      const { blocks, inflatedBytes } = await readLeaf(opened, index, span.interval);
      const spans = spansOf(blocks, span.interval, `leaf page ${index}, block`);
      return { value: spans, bytes: inflatedBytes + spans.length * ENTRY_OVERHEAD };
    });
  }

  /** The records of a block, in key order. They are views of the cached block: copy what leaves the reader. */
  records(span: Span, signal: AbortSignal | undefined): Promise<readonly FileRecord[]> {
    return this.load(span, signal, async (opened) => {
      const block = { entry: span, offset: span.offset };
      const records = await readBlock(opened, block, span.interval, span.where);
      const inflatedBytes = records[0]!.key.buffer.byteLength;
      return { value: records, bytes: inflatedBytes + records.length * ENTRY_OVERHEAD };
    });
  }

  /** One part of the file, parsed: from the cache, or with a read its callers share. */
  private async load<T extends object>(
    span: Span,
    signal: AbortSignal | undefined,
    parse: (opened: OpenedFile) => Promise<{ value: T; bytes: number }>,
  ): Promise<T> {
    signal?.throwIfAborted();
    // An offset belongs to one page or one block, so it always stands for the same type.
    const hit = this.cache.get(span.offset) as T | undefined;
    if (hit !== undefined) {
      this.counters.cacheHits += 1;
      return hit;
    }
    return this.shared.join(span.offset, signal, async (shared) => {
      const { value, bytes } = await parse(this.openedFor(shared));
      this.cache.put(span.offset, value, bytes);
      return value;
    });
  }

  /** The open file as the format code takes it, with reads that end with `signal`. */
  private openedFor(signal: AbortSignal): OpenedFile {
    const read = (offset: number, length: number) => this.read(offset, length, signal);
    return { ...this.opened, source: { size: this.head.size, read } };
  }

  private async read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
    const end = offset + length;
    if (end <= this.head.bytes.length) return this.head.bytes.subarray(offset, end);
    const context = { url: this.url, counters: this.counters, signal };
    const { bytes, total } = await fetchRange(context, offset, end - 1);
    if (total !== this.head.size) throw new IndexedFileError('DAMAGED', 'the file changed its size while it was read');
    return bytes;
  }
}

async function readHead(context: Parameters<typeof fetchRange>[0], wholeBytes: number | null): Promise<Head> {
  if (wholeBytes !== null) {
    const bytes = await fetchWhole(context, wholeBytes);
    return { bytes, size: bytes.length };
  }
  const { bytes, total } = await fetchRange(context, 0, OPEN_WINDOW - 1);
  return { bytes, size: total };
}

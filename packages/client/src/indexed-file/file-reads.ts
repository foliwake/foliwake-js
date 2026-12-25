// The checked parts of one open file: its index pages and blocks, from memory or read once for all who want them. Every
// parse and check is the format's own code (format/).
import { BlockCache } from './block-cache.js';
import { OPEN_WINDOW } from './format/constants.js';
import { childInterval } from './format/index-pages.js';
import { type Interval, WHOLE } from './format/interval.js';
import { compareBytes } from './format/keys.js';
import { type OpenedFile, openFile, type Placed, readBlock, readLeaf } from './format/open.js';
import type { FileRecord } from './format/records.js';
import { type Counters, fetchHead, fetchWhole, type OpenedHead, type RequestContext } from './http.js';
import { Limiter } from './limiter.js';
import { PartReader } from './part-reader.js';
import { type Budget, forcedPlan, freePlan, type ReadPlan, unlimited } from './read-plan.js';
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
  /** Background reads at once. */
  parallel: number;
}

export interface OpenRequest {
  signal?: AbortSignal;
  accept?: readonly string[];
  /** The largest file to read whole; null: read it part by part. */
  wholeBytes: number | null;
  /** Whether slices may be used when the server offers them. */
  useSlices: boolean;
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
    /** Reads the bytes, and knows how. */
    readonly parts: PartReader,
    readonly opened: OpenedFile,
    readonly counters: Counters,
    /** The turns of the background reads: those of `prefetch`, and reloads of damaged slices. */
    readonly background: Limiter,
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
  static async open(url: string, options: OpenRequest, limits: ReadLimits): Promise<FileReads> {
    const counters: Counters = { requests: 0, bytes: 0, cacheHits: 0, aborted: 0 };
    const context = { url, counters, signal: options.signal };
    const head = await readHead(context, options);
    const read = async (at: number, length: number) => head.bytes.subarray(at, at + length);
    const source = { size: head.file.size, read };
    const opened = await openFile(source, options.accept === undefined ? {} : { accept: options.accept });
    const background = new Limiter(limits.parallel);
    return new FileReads(new PartReader(head, counters, background), opened, counters, background, limits);
  }

  /** True when `span` can be had without a request. */
  isAtHand(span: Span): boolean {
    return this.parts.holds(span) || this.cache.has(span.offset);
  }

  /** How to read `span` within `budget`, which is charged; null when it does not fit. */
  plan(span: Span, budget: Budget): ReadPlan | null {
    return this.isAtHand(span) ? freePlan(budget) : this.parts.plan(span, budget);
  }

  /** How to read `span` by its exact range, which `budget` is charged for and cannot refuse. */
  rangePlan(span: Span, budget: Budget): ReadPlan {
    return this.isAtHand(span) ? freePlan(budget) : forcedPlan(span, budget);
  }

  /** The blocks of a list. Without a `plan` the read has no limits. */
  async blocks(list: BlockList, signal: AbortSignal | undefined, plan?: ReadPlan): Promise<readonly Span[]> {
    if (list.page === null) return this.rootBlocks;
    const { span, index } = list.page;
    return this.load(span, signal, plan, async (opened) => {
      const { blocks, inflatedBytes } = await readLeaf(opened, index, span.interval);
      const spans = spansOf(blocks, span.interval, `leaf page ${index}, block`);
      return { value: spans, bytes: inflatedBytes + spans.length * ENTRY_OVERHEAD };
    });
  }

  /** The records of a block, in key order. They are views of the cached block: copy what leaves the reader. */
  records(span: Span, signal: AbortSignal | undefined, plan?: ReadPlan): Promise<readonly FileRecord[]> {
    return this.load(span, signal, plan, async (opened) => {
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
    given: ReadPlan | undefined,
    parse: (opened: OpenedFile) => Promise<{ value: T; bytes: number }>,
  ): Promise<T> {
    signal?.throwIfAborted();
    // An offset belongs to one page or one block, so it always stands for the same type.
    const hit = this.cache.get(span.offset) as T | undefined;
    if (hit !== undefined) {
      this.counters.cacheHits += 1;
      return hit;
    }
    const plan = given ?? this.plan(span, unlimited())!;
    const { value, spent } = await this.shared.join(span.offset, signal, (shared) =>
      this.parts.read(span, plan, { shared, caller: signal }, async (read) => {
        const parsed = await parse({ ...this.opened, source: { size: this.opened.header.fileSize, read } });
        this.cache.put(span.offset, parsed.value, parsed.bytes);
        return parsed.value;
      }),
    );
    plan.budget.settle(plan.reserved, spent);
    return value;
  }
}

/** The first request. Slices the caller does not want are forgotten here. */
async function readHead(context: RequestContext, { wholeBytes, useSlices }: OpenRequest): Promise<OpenedHead> {
  if (wholeBytes !== null) {
    const bytes = await fetchWhole(context, wholeBytes);
    return { bytes, file: { url: context.url, size: bytes.length, etag: null }, slices: null };
  }
  const head = await fetchHead(context, OPEN_WINDOW);
  return useSlices ? head : { ...head, slices: null };
}

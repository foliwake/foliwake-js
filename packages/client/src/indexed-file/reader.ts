// The open file as a caller uses it: lookups, pages and background reads over FileReads.
import { invalidArgument, publicError } from './errors.js';
import { FileReads, lastAtOrBelow } from './file-reads.js';
import { equalBytes } from './format/keys.js';
import type { FileRecord } from './format/records.js';
import { checkRowPayload } from './format/rows.js';
import { cursorBehind, fullKey, type KeyRange, prefixRange, rangeAfter, scanRange } from './key-range.js';
import { fileLimits, MAX_PREFETCH_KEYS, pageLimit, readBudget } from './options.js';
import { readPage } from './page-read.js';
import { type EntryPage, iterate, publicPage } from './pages.js';
import { Prefetcher } from './prefetch.js';
import type {
  EachOptions,
  IndexedEntry,
  IndexedFile,
  IndexedFileMeta,
  IndexedFileStats,
  IndexedPage,
  IndexedValue,
  KeyParts,
  LookupKey,
  OpenIndexedFileOptions,
  PageOptions,
  PrefixOptions,
  ScanOptions,
} from './types.js';

function metaOf({ opened }: FileReads): IndexedFileMeta {
  const { meta, header } = opened;
  return Object.freeze({
    tag: meta.tag,
    key: meta.key,
    payload: meta.payload,
    columns: meta.columns ?? null,
    primaryKey: meta.primaryKey ?? null,
    records: header.recordCount,
    bytes: header.fileSize,
  });
}

type Entries<Value> = AsyncGenerator<IndexedEntry<Value>, void, undefined>;
type PrefetchTarget = Parameters<IndexedFile['prefetch']>[0];

function isKeyList(target: PrefetchTarget): target is readonly LookupKey[] {
  return Array.isArray(target);
}

class Reader<Value> implements IndexedFile<Value> {
  readonly meta: IndexedFileMeta;
  private readonly prefetcher: Prefetcher;

  constructor(
    private readonly reads: FileReads,
    limits: { parallel: number; prefetchBudgetBytes: number },
  ) {
    this.meta = metaOf(reads);
    this.prefetcher = new Prefetcher(reads, limits.parallel, limits.prefetchBudgetBytes);
  }

  get stats(): IndexedFileStats {
    const { counters, parts } = this.reads;
    return { ...counters, transport: parts.transport, fallback: parts.fallback };
  }

  async get(lookup: LookupKey, options: { signal?: AbortSignal } = {}): Promise<Value | null> {
    const key = fullKey(this.meta.key, lookup);
    options.signal?.throwIfAborted();
    try {
      const record = await this.find(key, options.signal);
      return record === null ? null : this.valueOf(record);
    } catch (error) {
      throw publicError(error);
    }
  }

  async scan(options: ScanOptions = {}): Promise<IndexedPage<Value>> {
    return publicPage(await this.entryPage(scanRange(this.meta.key, options), options));
  }

  async prefix(parts: KeyParts, options: PrefixOptions = {}): Promise<IndexedPage<Value>> {
    return publicPage(await this.entryPage(prefixRange(this.meta.key, parts, options), options));
  }

  async *scanEach(options: EachOptions<ScanOptions> = {}): Entries<Value> {
    yield* this.each(scanRange(this.meta.key, options), options);
  }

  async *prefixEach(parts: KeyParts, options: EachOptions<PrefixOptions> = {}): Entries<Value> {
    yield* this.each(prefixRange(this.meta.key, parts, options), options);
  }

  async prefetch(target: PrefetchTarget, options: { signal?: AbortSignal } = {}): Promise<void> {
    if (isKeyList(target)) {
      if (target.length > MAX_PREFETCH_KEYS) throw invalidArgument(`prefetch takes ${MAX_PREFETCH_KEYS} keys at most`);
      const keys = target.map((key) => fullKey(this.meta.key, key));
      await this.prefetcher.keys(keys, options.signal);
      return;
    }
    await this.prefetcher.range(scanRange(this.meta.key, target), options.signal);
  }

  private async find(key: Uint8Array, signal: AbortSignal | undefined): Promise<FileRecord | null> {
    const { lists } = this.reads;
    const list = lists[lastAtOrBelow(lists, key)];
    if (list === undefined) return null;
    const blocks = await this.reads.blocks(list, signal);
    const block = blocks[lastAtOrBelow(blocks, key)];
    if (block === undefined) return null;
    const records = await this.reads.records(block, signal);
    const record = records[lastAtOrBelow(records, key)];
    return record !== undefined && equalBytes(record.key, key) ? record : null;
  }

  private each(range: KeyRange, options: EachOptions<PageOptions>): Entries<Value> {
    const { limit, signal } = options;
    pageLimit(limit);
    const read = (after = options.after, left?: number) => {
      const page: PageOptions = {};
      if (after !== undefined) page.after = after;
      if (left !== undefined) page.limit = left;
      if (signal !== undefined) page.signal = signal;
      // Block by block: a block that cannot be read never hides the records before it.
      return this.entryPage(range, page, true);
    };
    return iterate(read, limit, signal);
  }

  private async entryPage(range: KeyRange, options: PageOptions, isOneBlock = false): Promise<EntryPage<Value>> {
    const { signal } = options;
    const bounds = { limit: pageLimit(options.limit), budget: readBudget(options.budget), isOneBlock };
    const request = { range: rangeAfter(range, options.after), signal, ...bounds };
    try {
      const { records, complete } = await readPage(this.reads, request);
      const entries = records.map((record) => ({ encodedKey: record.key.slice(), value: this.valueOf(record) }));
      const last = records.at(-1);
      return { entries, next: complete || last === undefined ? null : cursorBehind(last.key) };
    } catch (error) {
      throw publicError(error);
    }
  }

  /** A record's value, checked (its payload, and that it belongs to its key). Never shares memory with the cache. */
  private valueOf(record: FileRecord): Value {
    const { meta } = this.reads.opened;
    // `Value` is the caller's assertion (IndexedFile): nothing here can check it.
    if (meta.payload === 'bytes') return record.payload.slice() as Value;
    const rows = checkRowPayload(meta, record.key, record.payload, 'record');
    return (meta.payload === 'row-json-group/1' ? rows : rows[0]) as Value;
  }
}

/** The address as the page means it now: a later navigation or `<base>` does not move an open file. */
function absolute(url: string | URL): string {
  try {
    return new URL(url, globalThis.document?.baseURI ?? globalThis.location?.href).href;
  } catch {
    throw invalidArgument('url is not a URL');
  }
}

/**
 * Opens an indexed file (`.fwix`) by its URL with one request, the first 64 KiB, and checks its header, meta and
 * index. Later calls read only the index pages and blocks they need, each with one bounded range request, or as one or
 * two slices that every cache may keep where the server offers them.
 *
 * @param url - Where the file is; resolved once, against the page. A redirect is followed here, and later calls read
 *   the address it led to. That address must keep answering the same file: a change is `FILE_CHANGED` when the server
 *   sends a strong `ETag` or the size differs, and can go unnoticed otherwise.
 * @param options - The signal of the opening, the tags the caller accepts, the cache's bounds, slices,
 *   whole-file mode.
 * @returns The open file. It holds no connection and needs no closing.
 */
export async function openIndexedFile<Value = IndexedValue>(
  url: string | URL,
  options: OpenIndexedFileOptions = {},
): Promise<IndexedFile<Value>> {
  const limits = fileLimits(options);
  const { signal, accept } = options;
  if (accept !== undefined && !Array.isArray(accept)) throw invalidArgument('accept must be a list of tags');
  const reading = { wholeBytes: limits.wholeBytes, useSlices: options.slices !== false };
  const opening = { ...reading, ...(signal && { signal }), ...(accept && { accept }) };
  try {
    return new Reader<Value>(await FileReads.open(absolute(url), opening, limits), limits);
  } catch (error) {
    throw publicError(error);
  }
}

// The open file as a caller uses it: lookups, pages and background reads over FileReads.
import { invalidArgument, publicError } from './errors.js';
import { FileReads, lastAtOrBelow } from './file-reads.js';
import { equalBytes } from './format/keys.js';
import type { FileRecord } from './format/records.js';
import { checkRowPayload } from './format/rows.js';
import { cursorBehind, fullKey, type KeyRange, prefixRange, rangeAfter, scanRange } from './key-range.js';
import { checkLimit, DEFAULT_PAGE_LIMIT, fileLimits, readBudget } from './options.js';
import { readPage } from './page-read.js';
import { type EntryPage, pagesOf } from './pages.js';
import { Prefetcher } from './prefetch.js';
import type {
  IndexedFile,
  IndexedFileMeta,
  IndexedFileStats,
  IndexedPages,
  IndexedValue,
  KeyParts,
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

type PrefetchTarget = Parameters<IndexedFile['prefetch']>[0];

function isKeyList(target: PrefetchTarget): target is readonly KeyParts[] {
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
    return { ...this.reads.counters };
  }

  async get(parts: KeyParts, options: { signal?: AbortSignal } = {}): Promise<Value | null> {
    const key = fullKey(this.meta.key, parts);
    options.signal?.throwIfAborted();
    try {
      const record = await this.find(key, options.signal);
      return record === null ? null : this.valueOf(record);
    } catch (error) {
      throw publicError(error);
    }
  }

  scan(options: ScanOptions = {}): IndexedPages<Value> {
    return this.pages(() => scanRange(this.meta.key, options), options);
  }

  prefix(parts: KeyParts, options: PrefixOptions = {}): IndexedPages<Value> {
    return this.pages(() => prefixRange(this.meta.key, parts, options), options);
  }

  async prefetch(target: PrefetchTarget, options: { signal?: AbortSignal } = {}): Promise<void> {
    if (isKeyList(target)) {
      const keys = target.map((parts) => fullKey(this.meta.key, parts));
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

  /** `rangeOf` runs inside the promise, so a refused argument is a rejection like every other failure. */
  private pages(rangeOf: () => KeyRange, options: PageOptions): IndexedPages<Value> {
    const { limit, signal } = options;
    const read = async (after: string | null, most: number | null): Promise<EntryPage<Value>> => {
      checkLimit(limit);
      const range = rangeAfter(rangeOf(), after ?? options.after);
      const request = { range, limit: most ?? DEFAULT_PAGE_LIMIT, budget: readBudget(options.budget), signal };
      return this.entryPage(request);
    };
    return pagesOf(read, limit);
  }

  private async entryPage(request: Parameters<typeof readPage>[1]): Promise<EntryPage<Value>> {
    try {
      const { records, complete } = await readPage(this.reads, request);
      const entries = records.map((record) => ({ key: record.key.slice(), value: this.valueOf(record) }));
      const last = records.at(-1);
      return { entries, complete, next: complete || last === undefined ? null : cursorBehind(last.key) };
    } catch (error) {
      throw publicError(error);
    }
  }

  /** A record's value, checked (its payload, and that it belongs to its key). Never shares memory with the cache. */
  private valueOf(record: FileRecord): Value {
    const { meta } = this.reads.opened;
    // The caller names the type it expects (IndexedFile); the tag it accepts is what makes that true.
    if (meta.payload === 'bytes') return record.payload.slice() as Value;
    const rows = checkRowPayload(meta, record.key, record.payload, 'record');
    return (meta.payload === 'row-json-group/1' ? rows : rows[0]) as Value;
  }
}

/**
 * Opens an indexed file (`.fwix`) by its URL with one request, the first 64 KiB, and checks its header, meta and
 * index. Later calls read only the index pages and blocks they need, each with one bounded range request.
 *
 * @param url - Where the file is; relative to the page, like `fetch`.
 * @param options - The signal of the opening, the tags the caller accepts, the cache's bounds, whole-file mode.
 * @returns The open file. It holds no connection and needs no closing.
 */
export async function openIndexedFile<Value = IndexedValue>(
  url: string | URL,
  options: OpenIndexedFileOptions = {},
): Promise<IndexedFile<Value>> {
  const limits = fileLimits(options);
  const { signal, accept } = options;
  if (accept !== undefined && !Array.isArray(accept)) throw invalidArgument('accept must be a list of tags');
  const opening = { wholeBytes: limits.wholeBytes, ...(signal && { signal }), ...(accept && { accept }) };
  try {
    return new Reader<Value>(await FileReads.open(String(url), opening, limits), limits);
  } catch (error) {
    throw publicError(error);
  }
}

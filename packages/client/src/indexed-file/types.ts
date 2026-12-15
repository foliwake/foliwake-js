// The public shapes of the indexed file reader.
import type { JsonValue } from './format/canonical-json.js';
import type { GeoPoint, KeyValue } from './format/keys.js';
import type { Column, ColumnType, KeyComponent, PayloadKind } from './format/meta.js';
import type { Row } from './format/rows.js';

export type { Column, ColumnType, GeoPoint, JsonValue, KeyComponent, KeyValue, PayloadKind, Row };

/**
 * What a record holds, by the file's payload kind: a row (`row-json/1`), the rows of a group (`row-json-group/1`)
 * or bytes (`bytes`).
 */
export type IndexedValue = Row | Row[] | Uint8Array;

/** Options of `openIndexedFile`. */
export interface OpenIndexedFileOptions {
  /** Aborts the opening. Later calls take their own signal. */
  signal?: AbortSignal;
  /** The tags the caller understands; a file with another tag is `INCOMPATIBLE_TAG`. Default: any tag. */
  accept?: readonly string[];
  /** The most blocks and index pages kept in memory. Default 256. */
  cacheBlocks?: number;
  /** The most memory they may take, in bytes (estimated). Default 32 MiB. */
  cacheBytes?: number;
  /** Background reads `prefetch` runs at once. Default 4. */
  parallel?: number;
  /** The most bytes one `prefetch` call may request. Default 256 KiB. */
  prefetchBudgetBytes?: number;
  /** Reads the whole file with one plain GET and answers every call from memory. Default false. */
  whole?: boolean;
  /**
   * The largest file `whole` accepts. Default 8 MiB. A Foliwake site refuses a plain GET of a larger indexed file
   * (`HTTP`, status 403), so raise it only for files served by something else.
   */
  maxWholeBytes?: number;
}

/** What the file says about itself (checked, frozen). */
export interface IndexedFileMeta {
  /** The application's name for the content and its version. */
  readonly tag: string;
  /** The key's parts, in order. */
  readonly key: readonly KeyComponent[];
  /** What the records hold. */
  readonly payload: PayloadKind;
  /** The columns of a row; null for `bytes`. */
  readonly columns: readonly Column[] | null;
  /** The columns that order the rows of a group; null for the other payloads. */
  readonly primaryKey: readonly string[] | null;
  /** Records in the file. */
  readonly records: number;
  /** The file's size in bytes. */
  readonly bytes: number;
}

/** What the file cost so far. */
export interface IndexedFileStats {
  /** HTTP requests sent. */
  readonly requests: number;
  /** Body bytes received. */
  readonly bytes: number;
  /** Blocks and index pages answered from memory. */
  readonly cacheHits: number;
  /** Requests aborted because nobody waited for them any more. */
  readonly aborted: number;
}

/** The values of a key's parts, in order: all of them for one record, the leading ones for a range. */
export type KeyParts = readonly KeyValue[];

/** What one page may read. A page passes it only as far as its first record needs. */
export interface ReadBudget {
  /** Requests. Default 8. */
  requests?: number;
  /** Bytes requested. Default 1 MiB. */
  bytes?: number;
}

/** Options of every page. */
export interface PageOptions {
  /** The most rows of a page (default 100); for `for await`, the most rows in all (default: no limit). */
  limit?: number;
  /** `next` of an earlier page of the same call: continue strictly behind it. */
  after?: string;
  /** What one page may read. */
  budget?: ReadBudget;
  /** Aborts the call. */
  signal?: AbortSignal;
}

/** Options of `scan`. */
export interface ScanOptions extends PageOptions {
  /** Leading key parts of the first key, inclusive. Default: the start of the file. */
  from?: KeyParts;
  /** Leading key parts of the end, exclusive. Default: the end of the file. */
  to?: KeyParts;
}

/** Options of `prefix`. */
export interface PrefixOptions extends PageOptions {
  /** A lower bound, inclusive, for the parts that follow the prefix. Not together with `startsWith`. */
  from?: KeyParts;
  /** Text that the next key part, a string, begins with. */
  startsWith?: string;
}

/** A part of a range, in key order. */
export interface IndexedPage<Value> {
  /** The records' values. May be shorter than `limit`: look at `complete`. */
  rows: Value[];
  /** True when the range has no record behind this page. */
  complete: boolean;
  /** Where the next page starts; null when the page is complete. Opaque: only pass it as `after`. */
  next: string | null;
}

/** A record as `for await` gives it. */
export interface IndexedEntry<Value> {
  /** The key as stored (its encoded bytes). */
  key: Uint8Array;
  /** The record's value. */
  value: Value;
}

/** One page when awaited; every record of the range, page after page, with `for await`. */
export type IndexedPages<Value> = Promise<IndexedPage<Value>> & AsyncIterable<IndexedEntry<Value>>;

/** An open indexed file. `Value` is what the caller expects of its records; `accept` is what makes that safe. */
export interface IndexedFile<Value = IndexedValue> {
  /** What the file says about itself. */
  readonly meta: IndexedFileMeta;
  /** What the file cost so far. */
  readonly stats: IndexedFileStats;
  /** The record with exactly this key, or null. */
  get(key: KeyParts, options?: { signal?: AbortSignal }): Promise<Value | null>;
  /** The records from `from` to `to`, in key order. */
  scan(options?: ScanOptions): IndexedPages<Value>;
  /** The records whose key begins with these parts. Each part matches whole; `startsWith` matches a beginning. */
  prefix(parts: KeyParts, options?: PrefixOptions): IndexedPages<Value>;
  /**
   * Reads blocks in the background, for calls that will follow: of these keys, or the first ones of a range. Stays
   * within `prefetchBudgetBytes`. The promise resolves when the reads are over, also after a failed or aborted one.
   */
  prefetch(
    target: readonly KeyParts[] | { from?: KeyParts; to?: KeyParts },
    options?: { signal?: AbortSignal },
  ): Promise<void>;
}

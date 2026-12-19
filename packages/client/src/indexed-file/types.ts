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
  /** Aborts the opening only. Later calls take their own signal. */
  signal?: AbortSignal;
  /** The tags the caller understands; a file with another tag is `INCOMPATIBLE_TAG`. Default: any tag. */
  accept?: readonly string[];
  /** The most blocks and index pages kept in memory. Default 256. */
  cacheBlocks?: number;
  /** The most memory they may take, in bytes (estimated). Default 32 MiB. */
  cacheBytes?: number;
  /** Background reads `prefetch` runs at once, 1 to 16. Default 4. */
  parallel?: number;
  /** The most bytes one `prefetch` call may request; the first read that does not fit ends it. Default 256 KiB. */
  prefetchBudgetBytes?: number;
  /**
   * Reads the file's public slices where the server offers them: fixed parts that the browser and every cache on the
   * way may keep. A page (`scan`, `prefix`) reads up to its first record by ranges all the same. `false` always reads
   * byte ranges, which no cache keeps. Default true.
   */
  slices?: boolean;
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

/** How an open file reads its parts: from public slices, with byte ranges, or from memory when all of it is there. */
export type IndexedFileTransport = 'slices' | 'ranges' | 'memory';

/**
 * Why an open file went from slices to ranges: a slice answered with another status, with a `Content-Encoding` or with
 * another length, or the bytes of the slices were damaged.
 */
export type IndexedFileFallback = 'status' | 'encoding' | 'length' | 'damaged';

/** What the file cost so far, and how it is read. */
export interface IndexedFileStats {
  /** HTTP requests made. A slice that the browser's own cache answers counts too. */
  readonly requests: number;
  /** Body bytes received, from the network or from the browser's own cache. */
  readonly bytes: number;
  /** Blocks and index pages answered from memory. */
  readonly cacheHits: number;
  /** Requests aborted because nobody needed them any more. */
  readonly aborted: number;
  /** How parts that are not in memory are read now. */
  readonly transport: IndexedFileTransport;
  /** Why the file went from slices to ranges, which it keeps until it is opened again; null while it did not. */
  readonly fallback: IndexedFileFallback | null;
}

/** The values of a key's parts, in order: all of them for one record, the leading ones for a range. */
export type KeyParts = readonly KeyValue[];

/** The key of one record: all its parts, or `encodedKey` of an iterated record. */
export type LookupKey = KeyParts | Uint8Array;

/** What one page may read. A page passes it only as far as its first record needs. */
export interface ReadBudget {
  /** Requests. Default 8. */
  requests?: number;
  /** Bytes requested: of a slice, all of it. Default 1 MiB. */
  bytes?: number;
}

/** Options of every page. */
export interface PageOptions {
  /** The most rows of a page. Default 100. */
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

/**
 * Options of an iteration, made from those of a page: `limit` is the most records in all (default: no limit), and
 * there is no `budget`, because the loop reads one block at a time as the caller asks for records.
 */
export type EachOptions<Options extends PageOptions> = Omit<Options, 'budget'>;

/**
 * A part of a range, in key order. `rows` may be shorter than `limit`: `complete` says whether the range has no
 * record behind this page. If it has, `next` is where the next page starts; it is opaque, only pass it as `after`.
 */
export type IndexedPage<Value> =
  | { rows: Value[]; complete: true; next: null }
  | { rows: Value[]; complete: false; next: string };

/** A record as an iteration gives it. */
export interface IndexedEntry<Value> {
  /** The key as stored: `get` and `prefetch` take it as it is. */
  encodedKey: Uint8Array;
  /** The record's value. */
  value: Value;
}

/**
 * An open indexed file. `Value` is the caller's assertion about its records, like a type cast: the reader checks a row
 * against the columns the file itself states, never against `Value`.
 */
export interface IndexedFile<Value = IndexedValue> {
  /** What the file says about itself. */
  readonly meta: IndexedFileMeta;
  /** What the file cost so far. */
  readonly stats: IndexedFileStats;
  /** The record with exactly this key, or null. */
  get(key: LookupKey, options?: { signal?: AbortSignal }): Promise<Value | null>;
  /** One page of the records from `from` to `to`, in key order. */
  scan(options?: ScanOptions): Promise<IndexedPage<Value>>;
  /**
   * One page of the records whose key begins with these parts. Each part matches whole; `startsWith` matches a
   * beginning.
   */
  prefix(parts: KeyParts, options?: PrefixOptions): Promise<IndexedPage<Value>>;
  /** Every record of a `scan`, for `for await`. Reads nothing before the loop starts, and stops with it. */
  scanEach(options?: EachOptions<ScanOptions>): AsyncGenerator<IndexedEntry<Value>, void, undefined>;
  /** Every record of a `prefix`, for `for await`. Reads nothing before the loop starts, and stops with it. */
  prefixEach(
    parts: KeyParts,
    options?: EachOptions<PrefixOptions>,
  ): AsyncGenerator<IndexedEntry<Value>, void, undefined>;
  /**
   * Reads blocks in the background, for calls that will follow: of these keys (at most 1,000), or the first ones of
   * a range. Stays within `prefetchBudgetBytes`. A refused argument rejects; after that the promise always resolves,
   * when the reads are over, also when one failed or the signal was aborted.
   */
  prefetch(
    target: readonly LookupKey[] | { from?: KeyParts; to?: KeyParts },
    options?: { signal?: AbortSignal },
  ): Promise<void>;
}

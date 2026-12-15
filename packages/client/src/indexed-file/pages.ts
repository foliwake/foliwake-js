// Pages as a caller sees them, and the iteration over every page of a range.
import type { IndexedEntry, IndexedPage } from './types.js';

export interface EntryPage<Value> {
  entries: IndexedEntry<Value>[];
  /** The cursor behind the page; null when the range has no record behind it. */
  next: string | null;
}

export function publicPage<Value>({ entries, next }: EntryPage<Value>): IndexedPage<Value> {
  const rows = entries.map((entry) => entry.value);
  return next === null ? { rows, complete: true, next } : { rows, complete: false, next };
}

/**
 * Every record of a range, page after page: `read` gives the page behind a cursor (undefined: the first page) with at
 * most `limit` records. Nothing is read before the first record is asked for, and none is given after an abort.
 */
export async function* iterate<Value>(
  read: (after: string | undefined, limit: number | undefined) => Promise<EntryPage<Value>>,
  limit: number | undefined,
  signal: AbortSignal | undefined,
): AsyncGenerator<IndexedEntry<Value>, void, undefined> {
  let left = limit;
  let after: string | undefined;
  for (;;) {
    const { entries, next } = await read(after, left);
    signal?.throwIfAborted();
    for (const entry of entries) {
      yield entry;
      signal?.throwIfAborted();
    }
    if (left !== undefined) left -= entries.length;
    if (next === null || left === 0) return;
    after = next;
  }
}

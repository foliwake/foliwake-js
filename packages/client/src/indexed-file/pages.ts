// What `scan` and `prefix` return: a promise of one page that can also be iterated, record by record, over every
// page of the range.
import type { IndexedEntry, IndexedPage, IndexedPages } from './types.js';

export interface EntryPage<Value> {
  entries: IndexedEntry<Value>[];
  complete: boolean;
  next: string | null;
}

/** Reads the page behind `after` with at most `limit` records; null: the caller's own start, the default limit. */
export type ReadEntries<Value> = (after: string | null, limit: number | null) => Promise<EntryPage<Value>>;

async function* allEntries<Value>(
  first: Promise<EntryPage<Value>>,
  read: ReadEntries<Value>,
  limit: number | undefined,
): AsyncGenerator<IndexedEntry<Value>, void, undefined> {
  let left = limit ?? Number.POSITIVE_INFINITY;
  let page = await first;
  for (;;) {
    yield* page.entries;
    left -= page.entries.length;
    if (page.next === null || left <= 0) return;
    page = await read(page.next, limit === undefined ? null : left);
  }
}

function publicPage<Value>({ entries, complete, next }: EntryPage<Value>): IndexedPage<Value> {
  return { rows: entries.map((entry) => entry.value), complete, next };
}

/** Starts the first page at once; iterating reads the following pages as the caller asks for their records. */
export function pagesOf<Value>(read: ReadEntries<Value>, limit: number | undefined): IndexedPages<Value> {
  const first = read(null, limit ?? null);
  const page = first.then(publicPage);
  const iterate = () => {
    // The iteration reports a failed first page itself.
    page.catch(() => undefined);
    return allEntries(first, read, limit);
  };
  return Object.assign(page, { [Symbol.asyncIterator]: iterate });
}

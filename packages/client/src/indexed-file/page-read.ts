// One page of a range: blocks in key order until the limit, the budget or the end of the range. Whether the range
// goes on is always known from the index, so the answer to "is there more?" costs no read.
import { type FileReads, lastAtOrBelow, type Span } from './file-reads.js';
import { compareBytes } from './format/keys.js';
import type { FileRecord } from './format/records.js';
import { isPast, type KeyRange } from './key-range.js';
import type { ReadBudget } from './types.js';

export interface PageRequest {
  range: KeyRange;
  limit: number;
  budget: Required<ReadBudget>;
  /** Ends the page with the block that gave its first record, also when the next one is in memory. */
  isOneBlock: boolean;
  signal: AbortSignal | undefined;
}

export interface RecordPage {
  records: FileRecord[];
  complete: boolean;
}

/** What a page has taken and spent. */
class PageState {
  readonly records: FileRecord[] = [];
  private requests = 0;
  private bytes = 0;

  constructor(
    private readonly reads: FileReads,
    private readonly request: PageRequest,
  ) {}

  get isFull(): boolean {
    return this.records.length >= this.request.limit;
  }

  /** Whether the page may go on to `span`; counts the read. Until it has its first record, a page always may. */
  admits(span: Span): boolean {
    if (this.isFull || (this.request.isOneBlock && this.records.length > 0)) return false;
    if (this.reads.isAtHand(span)) return true;
    const { budget } = this.request;
    const fits = this.requests + 1 <= budget.requests && this.bytes + span.size <= budget.bytes;
    if (!fits && this.records.length > 0) return false;
    this.requests += 1;
    this.bytes += span.size;
    return true;
  }

  end(complete: boolean): RecordPage {
    return { records: this.records, complete };
  }
}

/** Where a range starts in a list of children: the child that may hold its first key. */
function firstIndex(items: readonly { key: Uint8Array }[], range: KeyRange): number {
  return Math.max(0, lastAtOrBelow(items, range.low));
}

/** Takes the records of one block; the page's end when it is reached inside the block, else null. */
function takeRecords(state: PageState, records: readonly FileRecord[], range: KeyRange): RecordPage | null {
  for (const record of records) {
    if (compareBytes(record.key, range.low) < 0) continue;
    if (isPast(range, record.key)) return state.end(true);
    if (state.isFull) return state.end(false);
    state.records.push(record);
  }
  return null;
}

/** Takes the blocks of one list; the page's end when it is reached there, else null. */
async function takeBlocks(
  reads: FileReads,
  state: PageState,
  blocks: readonly Span[],
  { range, signal }: PageRequest,
): Promise<RecordPage | null> {
  for (const block of blocks.slice(firstIndex(blocks, range))) {
    if (isPast(range, block.key)) return state.end(true);
    if (!state.admits(block)) return state.end(false);
    const end = takeRecords(state, await reads.records(block, signal), range);
    if (end !== null) return end;
  }
  return null;
}

export async function readPage(reads: FileReads, request: PageRequest): Promise<RecordPage> {
  const { range, signal } = request;
  signal?.throwIfAborted();
  const state = new PageState(reads, request);
  if (isPast(range, range.low)) return state.end(true);
  for (const list of reads.lists.slice(firstIndex(reads.lists, range))) {
    if (isPast(range, list.key)) return state.end(true);
    if (state.isFull || (list.page !== null && !state.admits(list.page.span))) return state.end(false);
    const end = await takeBlocks(reads, state, await reads.blocks(list, signal), request);
    if (end !== null) return end;
  }
  return state.end(true);
}

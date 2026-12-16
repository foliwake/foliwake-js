// The bytes of the parts of one open file: from its first bytes in memory, from its public slices, or with one bounded
// range each. Slices that turn out not to be good enough are replaced by the range, and the file stays on ranges.
import { IndexedFileError as FormatError } from './format/errors.js';
import { type Counters, fetchRange, fetchSlices, type OpenedHead, SliceRefusal } from './http.js';
import { type Budget, type Cost, planRead, rangeCost, type ReadPlan, slicesCost, sumOf } from './read-plan.js';
import { cutPart } from './slices.js';
import type { IndexedFileFallback, IndexedFileTransport } from './types.js';

/** Where a part lies in the file. */
export interface Part {
  offset: number;
  size: number;
}

/** Gives the bytes of one part. */
export type ReadBytes = () => Promise<Uint8Array>;

/** What became of a part, and what its requests asked for. */
export interface PartResult<T> {
  value: T;
  spent: Cost;
}

/** Why slices were not good enough; null when the failure is no reason to read the part another way. */
function fallbackReason(error: unknown): IndexedFileFallback | null {
  if (error instanceof SliceRefusal) return error.reason;
  return error instanceof FormatError && error.code === 'DAMAGED' ? 'damaged' : null;
}

export class PartReader {
  private switchedFor: IndexedFileFallback | null = null;

  constructor(
    /** The first bytes of the file (all of it in whole mode), and which file it is. */
    private readonly head: OpenedHead,
    private readonly counters: Counters,
  ) {}

  /** How parts are read now. */
  get transport(): IndexedFileTransport {
    if (this.head.bytes.length === this.head.file.size) return 'memory';
    return this.sliceAddress === null ? 'ranges' : 'slices';
  }

  /** Why the file went from slices to ranges, for good; null while it did not. */
  get fallback(): IndexedFileFallback | null {
    return this.switchedFor;
  }

  /** True when the part lies in the first bytes, which are in memory. */
  holds({ offset, size }: Part): boolean {
    return offset + size <= this.head.bytes.length;
  }

  /** How to read `part` within `budget`, which is charged; null when it does not fit. */
  plan(part: Part, budget: Budget): ReadPlan | null {
    return planRead(part, { size: this.head.file.size, address: this.sliceAddress }, budget);
  }

  /** Reads one part as planned; `use` checks its bytes, and refuses damaged ones before it keeps anything. */
  async read<T>(
    part: Part,
    plan: ReadPlan,
    signal: AbortSignal,
    use: (read: ReadBytes) => Promise<T>,
  ): Promise<PartResult<T>> {
    const byRange = () => use(() => this.readRange(part, signal));
    if (plan.slices.length === 0) return { value: await byRange(), spent: rangeCost(part) };
    const spent = slicesCost(plan.slices);
    try {
      return { value: await use(() => this.readSlices(part, plan, signal)), spent };
    } catch (error) {
      const reason = fallbackReason(error);
      if (reason === null) throw error;
      this.switchedFor ??= reason;
      try {
        return { value: await byRange(), spent: sumOf(spent, rangeCost(part)) };
      } finally {
        if (reason === 'damaged') await this.renewSlices(plan, signal);
      }
    }
  }

  private async readRange(part: Part, signal: AbortSignal): Promise<Uint8Array> {
    const end = part.offset + part.size;
    if (this.holds(part)) return this.head.bytes.subarray(part.offset, end);
    return fetchRange(this.head.file, this.counters, signal, [part.offset, end - 1]);
  }

  private async readSlices(part: Part, { slices }: ReadPlan, signal: AbortSignal): Promise<Uint8Array> {
    return cutPart(slices, await fetchSlices(slices, this.counters, signal), part);
  }

  /**
   * Asks once more for slices whose bytes were damaged, past the browser's cache, when the budget allows it: a wrong
   * copy there is replaced by what the network gives now. The range decides the answer, so a failure here is silent.
   */
  private async renewSlices({ slices, budget }: ReadPlan, signal: AbortSignal): Promise<void> {
    if (!budget.take(slicesCost(slices))) return;
    await fetchSlices(slices, this.counters, signal, 'reload').catch(() => undefined);
  }

  /** Where the file's slices are; null when it is read by ranges. */
  private get sliceAddress(): string | null {
    return this.switchedFor === null ? this.head.slices : null;
  }
}

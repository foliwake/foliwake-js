// Background reads: blocks that later calls will want, within a budget of bytes and a number of reads at once. A
// failed read is not reported here; the call that needs the block reads it again and reports it.
import { type FileReads, lastAtOrBelow, type Span } from './file-reads.js';
import { isPast, type KeyRange } from './key-range.js';

/** Runs at most `max` tasks at once; the others wait for their turn. */
class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running += 1;
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      // A waiting task takes over this one's place.
      if (next !== undefined) next();
      else this.running -= 1;
    }
  }
}

/** A read that failed or was aborted: nobody asked for its result yet. */
const silent = () => undefined;

/** One call of `prefetch`: what it may still request. */
interface Job {
  left: number;
  readonly taken: Set<number>;
  readonly signal: AbortSignal | undefined;
}

export class Prefetcher {
  private readonly limiter: Limiter;

  constructor(
    private readonly reads: FileReads,
    parallel: number,
    private readonly budgetBytes: number,
  ) {
    this.limiter = new Limiter(parallel);
  }

  /** The blocks of these keys, in the order given. */
  async keys(keys: readonly Uint8Array[], signal: AbortSignal | undefined): Promise<void> {
    const job = this.job(signal);
    await Promise.all(keys.map((key) => this.key(job, key).catch(silent)));
  }

  /** The first blocks of a range. */
  async range(range: KeyRange, signal: AbortSignal | undefined): Promise<void> {
    if (isPast(range, range.low)) return;
    const job = this.job(signal);
    const started: Promise<void>[] = [];
    await this.startRange(job, range, started).catch(silent);
    await Promise.all(started);
  }

  private job(signal: AbortSignal | undefined): Job {
    return { left: this.budgetBytes, taken: new Set(), signal };
  }

  private async key(job: Job, key: Uint8Array): Promise<void> {
    const list = this.reads.lists[lastAtOrBelow(this.reads.lists, key)];
    if (list === undefined) return;
    const blocks = await this.blocksOf(job, list);
    const block = blocks?.[lastAtOrBelow(blocks, key)];
    if (block !== undefined && this.admits(job, block)) await this.load(job, block);
  }

  private async startRange(job: Job, range: KeyRange, started: Promise<void>[]): Promise<void> {
    const { lists } = this.reads;
    for (const list of lists.slice(Math.max(0, lastAtOrBelow(lists, range.low)))) {
      if (isPast(range, list.key)) return;
      const blocks = await this.blocksOf(job, list);
      if (blocks === null) return;
      for (const block of blocks.slice(Math.max(0, lastAtOrBelow(blocks, range.low)))) {
        if (isPast(range, block.key) || !this.admits(job, block)) return;
        started.push(this.load(job, block).catch(silent));
      }
    }
  }

  /** The blocks of a list; null when the budget does not allow its index page. */
  private async blocksOf(job: Job, list: FileReads['lists'][number]): Promise<readonly Span[] | null> {
    if (list.page !== null && !this.admits(job, list.page.span)) return null;
    return this.limiter.run(() => this.reads.blocks(list, job.signal));
  }

  private async load(job: Job, block: Span): Promise<void> {
    if (this.reads.isAtHand(block)) return;
    await this.limiter.run(() => this.reads.records(block, job.signal));
  }

  /** Whether the call may read `span`; takes it from the budget once. */
  private admits(job: Job, span: Span): boolean {
    if (job.taken.has(span.offset) || this.reads.isAtHand(span)) return true;
    if (span.size > job.left) return false;
    job.left -= span.size;
    job.taken.add(span.offset);
    return true;
  }
}

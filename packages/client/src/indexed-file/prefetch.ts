// Background reads: blocks that later calls will want, within a budget of bytes and a number of reads at once. A
// failed read is not reported here; the call that needs the block reads it again and reports it.
import { type BlockList, type FileReads, lastAtOrBelow, type Span } from './file-reads.js';
import { isPast, type KeyRange } from './key-range.js';
import { Limiter } from './limiter.js';
import { Budget, type ReadPlan } from './read-plan.js';

/** A read that failed or was aborted: nobody asked for its result yet. */
const silent = () => undefined;

/** Thrown to a worker whose read the budget does not admit. */
class BudgetSpent extends Error {}

/** One call of `prefetch`: every part of the file it needs is read and charged at most once. */
class Job {
  private readonly parts = new Map<number, Promise<unknown>>();
  private readonly budget: Budget;
  private isSpent = false;

  constructor(
    private readonly reads: FileReads,
    private readonly limiter: Limiter,
    budgetBytes: number,
    readonly signal: AbortSignal | undefined,
  ) {
    this.budget = new Budget({ requests: Infinity, bytes: budgetBytes });
  }

  /** False when no further read may start. */
  get isOpen(): boolean {
    return !this.isSpent && this.signal?.aborted !== true;
  }

  blocks(list: BlockList): Promise<readonly Span[]> {
    if (list.page === null) return this.reads.blocks(list, this.signal);
    return this.once(list.page.span, (plan) => this.reads.blocks(list, this.signal, plan));
  }

  async block(span: Span): Promise<void> {
    await this.once(span, async (plan) => {
      if (!this.reads.isAtHand(span)) await this.reads.records(span, this.signal, plan);
    });
  }

  /** The one read of `span` in this job, whatever became of it: a failed or dropped part is not read again. */
  private once<T>(span: Span, load: (plan: ReadPlan) => Promise<T>): Promise<T> {
    const known = this.parts.get(span.offset);
    if (known !== undefined) return known as Promise<T>;
    const read = this.limiter.run(this.signal, async () => load(this.plan(span)));
    this.parts.set(span.offset, read);
    return read;
  }

  /** Takes a read from the budget, in the turn that sends it. The first one that does not fit ends the job. */
  private plan(span: Span): ReadPlan {
    const isRefused = this.isSpent && !this.reads.isAtHand(span);
    const plan = isRefused ? null : this.reads.plan(span, this.budget);
    if (plan !== null) return plan;
    this.isSpent = true;
    throw new BudgetSpent();
  }
}

/** Runs `step` in `count` workers until one says there is no more, or the job is over. */
async function work(job: Job, count: number, step: () => Promise<boolean>): Promise<void> {
  const worker = async () => {
    while (job.isOpen && (await step())) {
      // The next step takes the next piece of work.
    }
  };
  await Promise.all(Array.from({ length: count }, worker));
}

export class Prefetcher {
  private readonly limiter: Limiter;

  constructor(
    private readonly reads: FileReads,
    private readonly parallel: number,
    private readonly budgetBytes: number,
  ) {
    this.limiter = new Limiter(parallel);
  }

  /** The blocks of these keys, in the order given. */
  async keys(keys: readonly Uint8Array[], signal: AbortSignal | undefined): Promise<void> {
    const job = this.job(signal);
    let next = 0;
    await work(job, Math.min(this.parallel, keys.length), async () => {
      const key = keys[next];
      next += 1;
      if (key === undefined) return false;
      await this.key(job, key).catch(silent);
      return true;
    });
  }

  /** The first blocks of a range. */
  async range(range: KeyRange, signal: AbortSignal | undefined): Promise<void> {
    const job = this.job(signal);
    const blocks = this.blocksIn(job, range);
    await work(job, Math.min(this.parallel, this.reads.opened.header.blockCount), async () => {
      // An index page that cannot be read ends the range: the blocks under it are unknown.
      const next = await blocks.next().catch(silent);
      if (next === undefined || next.done === true) return false;
      await job.block(next.value).catch(silent);
      return true;
    });
  }

  private job(signal: AbortSignal | undefined): Job {
    return new Job(this.reads, this.limiter, this.budgetBytes, signal);
  }

  private async key(job: Job, key: Uint8Array): Promise<void> {
    const list = this.reads.lists[lastAtOrBelow(this.reads.lists, key)];
    if (list === undefined) return;
    const blocks = await job.blocks(list);
    const block = blocks[lastAtOrBelow(blocks, key)];
    if (block !== undefined) await job.block(block);
  }

  private async *blocksIn(job: Job, range: KeyRange): AsyncGenerator<Span, void, undefined> {
    if (isPast(range, range.low)) return;
    const { lists } = this.reads;
    for (const list of lists.slice(Math.max(0, lastAtOrBelow(lists, range.low)))) {
      if (isPast(range, list.key)) return;
      const blocks = await job.blocks(list);
      for (const block of blocks.slice(Math.max(0, lastAtOrBelow(blocks, range.low)))) {
        if (isPast(range, block.key)) return;
        yield block;
      }
    }
  }
}

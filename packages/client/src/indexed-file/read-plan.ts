// What a call may spend, and how one part of the file is read within it. Everything a read may come to need is set
// aside before its first request, so a fallback never passes the limits a caller was promised.
import { type Slice, slicesOf } from './slices.js';

/** Requests, and the bytes they ask for. */
export interface Cost {
  requests: number;
  bytes: number;
}

/** How a part is read: from its slices, or with one range when there are none. */
export interface ReadPlan {
  slices: readonly Slice[];
  /** What was set aside: the slices and the range that may have to replace them, or the range alone. */
  reserved: Cost;
  budget: Budget;
}

/** What one call may still spend. */
export class Budget {
  private requests: number;
  private bytes: number;

  constructor(limits: Cost) {
    this.requests = limits.requests;
    this.bytes = limits.bytes;
  }

  /** Takes `cost` when it fits. */
  take(cost: Cost): boolean {
    const fits = cost.requests <= this.requests && cost.bytes <= this.bytes;
    if (fits) this.charge(cost);
    return fits;
  }

  /** Takes `cost` whether it fits or not. */
  charge(cost: Cost): void {
    this.requests -= cost.requests;
    this.bytes -= cost.bytes;
  }

  /** Gives back what a read had reserved and did not need. */
  settle(reserved: Cost, spent: Cost): void {
    this.requests += Math.max(0, reserved.requests - spent.requests);
    this.bytes += Math.max(0, reserved.bytes - spent.bytes);
  }
}

/** The budget of a call without limits. */
export function unlimited(): Budget {
  return new Budget({ requests: Infinity, bytes: Infinity });
}

export function rangeCost(part: { size: number }): Cost {
  return { requests: 1, bytes: part.size };
}

export function slicesCost(slices: readonly Slice[]): Cost {
  return { requests: slices.length, bytes: slices.reduce((sum, { length }) => sum + length, 0) };
}

export function sumOf(a: Cost, b: Cost): Cost {
  return { requests: a.requests + b.requests, bytes: a.bytes + b.bytes };
}

/** A part that is in memory: nothing to spend. */
export function freePlan(budget: Budget): ReadPlan {
  return { slices: [], reserved: { requests: 0, bytes: 0 }, budget };
}

/**
 * The plan of one read: its slices with the allowance for a fallback, else its range, when the budget admits it. Null
 * when neither fits. `address` is where the slices are, or null for a file that is read by ranges.
 */
export function planRead(
  part: { offset: number; size: number },
  file: { size: number; address: string | null },
  budget: Budget,
): ReadPlan | null {
  const range = rangeCost(part);
  const slices = file.address === null ? [] : slicesOf(file.address, file.size, part);
  const withFallback = sumOf(slicesCost(slices), range);
  if (slices.length > 0 && budget.take(withFallback)) return { slices, reserved: withFallback, budget };
  return budget.take(range) ? { slices: [], reserved: range, budget } : null;
}

/** The plan of a read that a budget cannot refuse: one range, whatever is left. */
export function forcedPlan(part: { size: number }, budget: Budget): ReadPlan {
  const range = rangeCost(part);
  budget.charge(range);
  return { slices: [], reserved: range, budget };
}

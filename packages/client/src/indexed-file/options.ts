// Checks and defaults of the numbers a caller may pass.
import { invalidArgument } from './errors.js';
import type { OpenIndexedFileOptions, ReadBudget } from './types.js';

const MIB = 1_048_576;
const DEFAULT_PAGE_LIMIT = 100;
export const MAX_PREFETCH_KEYS = 1000;
const MAX_PARALLEL = 16;

function integer(value: number | undefined, fallback: number, min: number, name: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < min) throw invalidArgument(`${name} must be an integer from ${min}`);
  return value;
}

function parallelReads(value: number | undefined): number {
  const parallel = integer(value, 4, 1, 'parallel');
  if (parallel > MAX_PARALLEL) throw invalidArgument(`parallel must be at most ${MAX_PARALLEL}`);
  return parallel;
}

export interface FileLimits {
  cacheBlocks: number;
  cacheBytes: number;
  parallel: number;
  prefetchBudgetBytes: number;
  /** The largest file to read whole; null: read ranges. */
  wholeBytes: number | null;
}

export function fileLimits(options: OpenIndexedFileOptions): FileLimits {
  const wholeBytes = integer(options.maxWholeBytes, 8 * MIB, 1, 'maxWholeBytes');
  return {
    cacheBlocks: integer(options.cacheBlocks, 256, 1, 'cacheBlocks'),
    cacheBytes: integer(options.cacheBytes, 32 * MIB, 1, 'cacheBytes'),
    parallel: parallelReads(options.parallel),
    prefetchBudgetBytes: integer(options.prefetchBudgetBytes, 256 * 1024, 0, 'prefetchBudgetBytes'),
    wholeBytes: options.whole === true ? wholeBytes : null,
  };
}

export function pageLimit(limit: number | undefined): number {
  return integer(limit, DEFAULT_PAGE_LIMIT, 1, 'limit');
}

export function readBudget(budget: ReadBudget = {}): Required<ReadBudget> {
  return {
    requests: integer(budget.requests, 8, 0, 'budget.requests'),
    bytes: integer(budget.bytes, MIB, 0, 'budget.bytes'),
  };
}

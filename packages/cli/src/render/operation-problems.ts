// The problems a long operation stored with its answer, one form for all of them: a sync keeps them per source, a
// preview and a publication as content diagnostics.
import type { Operation, OperationResult, SyncResultCore } from '../core-types.js';
import type { Problem } from '../lib/problems.js';
import { canDim, contentProblems, problemLines } from './problems.js';
import { resultDetails, resultProblems } from './sync.js';

type Stored = Partial<OperationResult> & Partial<SyncResultCore>;

export function operationProblems(operation: Operation): Problem[] {
  const { results = [], diagnostics = [] } = (operation.result ?? {}) as Stored;
  return [...results.flatMap(resultProblems), ...contentProblems(diagnostics)];
}

/** The problems by page, with line, code and fix; with `verbose` also a sync's attempt and engine text. */
export function operationProblemLines(operation: Operation, { verbose = false }: { verbose?: boolean } = {}): string[] {
  const { results = [] } = (operation.result ?? {}) as Stored;
  const lines = problemLines(operationProblems(operation), { verbose, indent: '  ', dim: canDim(process.stderr) });
  return verbose ? [...lines, ...results.flatMap(resultDetails)] : lines;
}

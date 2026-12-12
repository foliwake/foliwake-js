// What the storage move commands print once a move runs: its state and progress, how it ended, a cancel, and
// the removal of the old copy. A move view names kinds only: no bucket, folder or key name.
import type {
  CancelMoveResult,
  Operation,
  MoveStorageResult,
  MoveView,
  RemoveOldStoragePlan,
  RemoveOldStorageResult,
} from '../core-types.js';
import { COMMAND } from '../settings.js';
import { bytesText, count, kindName, placeText } from './storage.js';

const C = COMMAND;

function ofTotal(done: number, total: number | null, text: (value: number) => string): string {
  return total === null ? text(done) : `${text(done)} of ${text(total)}`;
}

/** One line of progress: the step, files copied and checked, bytes copied. */
export function progressLine(view: MoveView): string {
  const files = ofTotal(view.objects.copied, view.objects.total, count);
  const bytes = ofTotal(view.bytes.copied, view.bytes.total, bytesText);
  const checked = count(view.objects.verified);
  return `  ${view.state}, step ${view.step}: ${files} file(s) copied, ${checked} checked, ${bytes}`;
}

function servingLine(view: MoveView): string {
  const kind = view.serving === 'from' ? view.from.kind : view.to.kind;
  const which = view.serving === 'from' ? 'the old storage' : 'the new storage';
  return `  Live is served from ${which} (${kindName(kind)}).`;
}

/** The view states in which a move's run holds publishing (the engine's hold: its run is live). */
const HOLDING_STATES: readonly MoveView['state'][] = ['running', 'stopping', 'finishing'];

/**
 * Whether publishing waits for this move. Only a live run holds it: a cancel, an end or a run that is gone
 * holds nothing, so after a pause only "open again" is worth saying.
 */
function publishingLines(view: MoveView): string[] {
  const holding = HOLDING_STATES.includes(view.state) && !view.stalled;
  if (holding && view.pausePublishing) return ['  Publishing is PAUSED until the move ends or stops.'];
  if (holding) return ['  Publishing goes on; it waits a moment at the switch.'];
  if (view.state === 'cancelling' && view.pausePublishing)
    return ['  Publishing was paused for this move; it is open again while the move is cancelled.'];
  return view.pausePublishing ? ['  Publishing was paused for this move and is open again.'] : [];
}

function errorLines(error: MoveView['error']): string[] {
  if (error === undefined) return [];
  const attempts = error.attempts > 1 ? `, ${error.attempts} attempts` : '';
  return [`  Error at ${error.step} (${error.at}${attempts}): ${error.code}: ${error.message}`];
}

function nextLines(view: MoveView): string[] {
  const next = [
    view.can.stop ? `stop it: \`${C} site move-storage --stop\`` : null,
    view.can.resume ? `resume it: \`${C} site move-storage --resume\`` : null,
    view.can.cancel ? `cancel it: \`${C} site cancel-move-storage\`` : null,
  ].filter((text) => text !== null);
  return next.length === 0 ? [] : [`  Next: ${next.join('; ')}.`];
}

function stateText(view: MoveView): string {
  return view.stalled ? `${view.state} (its run is gone; resume settles it)` : view.state;
}

/** A move as `site storage` and `site move-storage` show it: state, progress, where live is served from, next. */
export function moveLines(view: MoveView): string[] {
  const finished = view.finishedAt === undefined ? '' : `, ended ${view.finishedAt}`;
  const warnings = (view.warnings ?? []).map((warning) => `  Warning ${warning.code}: ${warning.message}`);
  return [
    `Storage move ${view.id} (${kindName(view.from.kind)} → ${kindName(view.to.kind)}): ${stateText(view)}`,
    progressLine(view),
    `  Started ${view.startedAt}, updated ${view.updatedAt}${finished}`,
    servingLine(view),
    ...publishingLines(view),
    ...errorLines(view.error),
    ...warnings,
    ...nextLines(view),
  ];
}

function cacheLines(result: MoveStorageResult | null): string[] {
  const failed = (result?.caches ?? []).filter((cache) => !cache.ok).map((cache) => cache.target);
  if (failed.length === 0) return [];
  return [`  Cache refresh failed for: ${failed.join(', ')}. The files are the same; refresh them when you can.`];
}

function doneLines(site: string, view: MoveView, result: MoveStorageResult | null): string[] {
  const copied =
    result === null ? '' : ` (${count(result.copied)} copied, ${count(result.alreadyThere)} already there)`;
  return [
    `Moved: site ${site} now uses ${kindName(view.to.kind)}; ${count(view.objects.verified)} file(s) checked${copied}.`,
    ...publishingLines(view),
    ...cacheLines(result),
    ...(view.warnings ?? []).map((warning) => `  Warning ${warning.code}: ${warning.message}`),
    `The old copy (${kindName(view.from.kind)}) is kept: remove it with \`${C} site remove-old-storage\`, or move ` +
      `back with \`${C} site move-storage --back\`.`,
  ];
}

/** How a followed move ended: done, cancelled, or what stopped it and what to do next. */
export function moveEndLines(site: string, view: MoveView, result: MoveStorageResult | null): string[] {
  if (view.state === 'done') return doneLines(site, view, result);
  if (view.state === 'cancelled') return ['The move was cancelled; the site keeps its storage.', ...moveLines(view)];
  return ['The move did not finish.', ...moveLines(view)];
}

/** A cancel whose operation ended while the move is still cancelling: it needs another cancel request. */
export function cancelStuckLines(view: MoveView, cancel: Operation): string[] {
  const error = cancel.error ? `: ${cancel.error.code}: ${cancel.error.message}` : '';
  return [
    `The cancel of storage move ${view.id} did not finish (operation ${cancel.id} ${cancel.state}${error}).`,
    `Cancel again to go on: \`${C} site cancel-move-storage\`.`,
    ...moveLines(view),
  ];
}

/** What `site cancel-move-storage` did. */
export function cancelResultLines(result: CancelMoveResult): string[] {
  const lines = [
    `Storage move ${result.move} cancelled: ${count(result.deleted)} file(s) it had copied were deleted from the ` +
      'new storage. The site keeps its storage.',
  ];
  if (result.bindingRestored) lines.push("  The site's state points at its storage again.");
  if (result.refsRestored > 0)
    lines.push(`  ${count(result.refsRestored)} ref(s) of the old copy put back as they were.`);
  if (result.refsLeftChanged > 0)
    lines.push(
      `  ${count(result.refsLeftChanged)} ref(s) of the old copy were changed since by others: left as they are.`,
    );
  return lines;
}

/** `site remove-old-storage`: the old copy, what is deleted, and what stops it now. */
export function removePlanLines(plan: RemoveOldStoragePlan): string[] {
  const keys = plan.keys === null ? [] : [`  Keys       key ID: ${plan.keys.keyId} · secret: ${plan.keys.secret}`];
  const lines = [
    `Remove the old copy of site ${plan.site} (left by move ${plan.previous.move})`,
    `  Where      ${placeText(plan.previous)}`,
    `  Files      ${count(plan.objects)} (${bytesText(plan.bytes)}) as copied at ${plan.asOf}: all DELETED.`,
    ...keys,
    '  The site and its current storage are not touched.',
  ];
  if (plan.problem) lines.push(`Refused now: ${plan.problem.code}: ${plan.problem.message}`);
  return lines;
}

/** What `site remove-old-storage` did. */
export function removeResultLines(result: RemoveOldStorageResult): string[] {
  return [
    `Old copy of site ${result.site} removed: ${count(result.deleted)} file(s) deleted from ${kindName(result.kind)}.`,
  ];
}

/** A cancel or removal whose operation did not succeed: why, and that running the command again goes on. */
export function unfinishedLines(operation: Operation, what: string, command: string): string[] {
  const error = operation.error ? `: ${operation.error.code}: ${operation.error.message}` : '';
  return [
    `${what} did not finish (${operation.state}${error}).`,
    `Run it again to go on: \`${C} ${command} --site ${operation.site}\`.`,
  ];
}

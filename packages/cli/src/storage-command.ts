// Base of the storage commands (`site storage`, `move-storage`, `cancel-move-storage`, `remove-old-storage`):
// the site's move, following it with progress, and the owner's confirmations.
import { CoreCommand } from './core-command.js';
import type { MoveStorageResult, MoveView, Operation } from './core-types.js';
import { cancelStuckLines, moveEndLines, progressLine } from './render/storage-move.js';
import { COMMAND } from './settings.js';
import { followMove, moveEnded, progressReporter } from './storage-move-follow.js';

/** How a waited-for move stands: its last view, and a cancel whose operation ended without cancelling it. */
export interface MoveOutcome {
  view: MoveView | null;
  stuckCancel: Operation | null;
}

const UNFINISHED_OPERATION = ['queued', 'running'];

/** The same move is still cancelling with the same cancel operation: its cancel ended without cancelling it. */
function stillCancelling(before: MoveView, after: MoveView | null): boolean {
  if (after === null || after.id !== before.id) return false;
  return after.state === 'cancelling' && after.operation === before.operation;
}

export abstract class StorageCommand extends CoreCommand {
  /** The site's unfinished move, else its last one; null when its storage never moved. */
  protected async currentMove(site: string): Promise<MoveView | null> {
    const answer = await this.core.sites.storageMove({ site });
    return answer.move;
  }

  /** The site's move, for an action on it; an error when its storage never moved. */
  protected async requireMove(site: string): Promise<MoveView> {
    const move = await this.currentMove(site);
    if (move === null) this.error(`Site ${site} has no storage move.`, { exit: 1 });
    return move;
  }

  /**
   * Follows the site's move until it ends, printing its progress. Also ends on a move that is cancelling while
   * its cancel's operation is over: the engine leaves that to another cancel request. The move is read again
   * first, since a cancel that succeeded may have ended between the two reads.
   */
  protected async followMoveOf(site: string): Promise<MoveOutcome> {
    const printProgress = this.progressPrinter();
    let latest: MoveView | null = null;
    let stuckCancel: Operation | null = null;
    const seen = (view: MoveView) => {
      latest = view;
      printProgress(view);
    };
    const stopWhen = async (view: MoveView) => {
      const cancel = await this.endedCancel(site, view);
      if (cancel === null) return false;
      latest = await this.currentMove(site);
      if (stillCancelling(view, latest)) stuckCancel = cancel;
      return stuckCancel !== null || moveEnded(latest);
    };
    const answer = await followMove(() => this.core.sites.storageMove({ site }), seen, { stopWhen });
    return { view: answer.move === null ? null : latest, stuckCancel };
  }

  /** Prints progress; the first view of a move that still runs says that leaving the wait stops nothing. */
  private progressPrinter(): (view: MoveView) => void {
    let announced = false;
    const report = progressReporter((view) => this.log(progressLine(view)));
    return (view) => {
      if (moveEnded(view)) return;
      if (!announced)
        this.log(`Following the move. Leaving does not stop it; \`${COMMAND} site move-storage --stop\` does.`);
      announced = true;
      report(view);
    };
  }

  /** The operation of the move's cancel when the move is cancelling and that operation is over; else null. */
  private async endedCancel(site: string, view: MoveView): Promise<Operation | null> {
    if (view.state !== 'cancelling' || view.operation === null) return null;
    const cancel = await this.core.operations.get({ site, id: view.operation });
    return UNFINISHED_OPERATION.includes(cancel.state) ? null : cancel;
  }

  /** Prints how the move ended; answers whether it ended in one of `okStates`. No move: nothing to wait for. */
  protected async reportOutcome(site: string, outcome: MoveOutcome, okStates: MoveView['state'][]): Promise<boolean> {
    const { view, stuckCancel } = outcome;
    if (view === null) return true;
    if (stuckCancel !== null) {
      for (const line of cancelStuckLines(view, stuckCancel)) this.log(line);
      return false;
    }
    for (const line of moveEndLines(site, view, await this.moveResult(site, view))) this.log(line);
    return okStates.includes(view.state) && !view.stalled;
  }

  /** The stored result of a finished move, for its counts and caches; null before it is done. */
  protected async moveResult(site: string, view: MoveView): Promise<MoveStorageResult | null> {
    if (view.state !== 'done' || view.operation === null) return null;
    const operation = await this.core.operations.get({ site, id: view.operation });
    return (operation.result as MoveStorageResult | undefined) ?? null;
  }

  /** The site id typed in a terminal; without one, `flag` is needed. */
  protected async askSiteId(site: string, question: string, flag: string): Promise<string> {
    this.requireTerminal(flag);
    const { isCancel, text } = await import('@clack/prompts');
    const answer = await text({ message: `Type the site id (${site}) ${question}`, placeholder: site });
    if (isCancel(answer)) this.error('Cancelled; nothing was changed.', { exit: 1 });
    return String(answer).trim();
  }

  /** A yes in a terminal; without one, `flag` is needed. No: an error, nothing changed. */
  protected async askYes(question: string, flag: string): Promise<void> {
    this.requireTerminal(flag);
    const { confirm, isCancel } = await import('@clack/prompts');
    const answer = await confirm({ message: question, initialValue: false });
    if (isCancel(answer) || answer !== true) this.error('Cancelled; nothing was changed.', { exit: 1 });
  }

  private requireTerminal(flag: string): void {
    if (process.stdin.isTTY && process.stdout.isTTY) return;
    this.error(`Not a terminal: pass ${flag} to go on without being asked.`, { exit: 2 });
  }
}

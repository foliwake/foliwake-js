// Base of the storage commands (`site storage`, `move-storage`, `cancel-move-storage`, `remove-old-storage`):
// the site's move, following it with progress, and the owner's confirmations.
import { CoreCommand } from './core-command.js';
import type { MoveStorageResult, MoveView, StorageMoveAnswer } from './core-types.js';
import { progressLine } from './render/storage-move.js';
import { COMMAND } from './settings.js';
import { followMove, progressReporter } from './storage-move-follow.js';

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

  /** Follows the site's move until it ends, printing its progress; answers the last `sites.storageMove`. */
  protected async followMoveOf(site: string): Promise<StorageMoveAnswer> {
    this.log(`Following the move. Leaving does not stop it; \`${COMMAND} site move-storage --stop\` does.`);
    const report = progressReporter((view) => this.log(progressLine(view)));
    return followMove(() => this.core.sites.storageMove({ site }), report);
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

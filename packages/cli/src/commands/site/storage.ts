// `foliwake site storage --site <id>`: where the site's releases are kept, its move and its old copy
// (core sites.storageSummary, sites.storageMove; --check: sites.checkStorage).
import { Flags } from '@oclif/core';

import type { MoveView, StorageCheck } from '../../core-types.js';
import { storageCheckLines, summaryLines } from '../../render/storage.js';
import { moveEndLines, moveLines } from '../../render/storage-move.js';
import { StorageCommand } from '../../storage-command.js';
import { moveEnded } from '../../storage-move-follow.js';

/** A check that did not pass, or a followed move that did not end done. */
function failed(check: StorageCheck | undefined, followed: MoveView | null): boolean {
  return check?.ok === false || (followed !== null && followed.state !== 'done');
}

export default class SiteStorage extends StorageCommand {
  static description =
    "Where a site's releases are kept: the kind of storage, its bucket or folder and key variable names (the " +
    "installation's owner), usage, the last check, a storage move and the old copy a move kept (core " +
    'sites.storageSummary, sites.storageMove)';

  static examples = [
    '<%= config.bin %> site storage --site my-site',
    '<%= config.bin %> site storage --site my-site --check',
    '<%= config.bin %> site storage --site my-site --wait --json',
  ];

  static flags = {
    ...StorageCommand.siteFlags,
    check: Flags.boolean({
      description:
        'check the storage now first: keys, reach, list, write, read, delete of its own test files, and count ' +
        "its files (the installation's owner; core sites.checkStorage)",
    }),
    wait: Flags.boolean({ description: 'follow an unfinished move until it ends or stops, with its progress' }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(SiteStorage);
    const { site } = await this.siteInput(flags.site);
    const check = flags.check ? await this.checkNow(site) : undefined;
    let move = await this.currentMove(site);
    const follow = flags.wait && !moveEnded(move);
    if (follow) move = await this.followToEnd(site);
    const summary = await this.core.sites.storageSummary({ site });
    for (const line of summaryLines(summary)) this.log(line);
    if (move !== null && !follow) for (const line of moveLines(move)) this.log(line);
    process.exitCode = failed(check, follow ? move : null) ? 1 : 0;
    return { ...(check ? { check } : {}), summary, move };
  }

  private async checkNow(site: string): Promise<StorageCheck> {
    const check = await this.core.sites.checkStorage({ site });
    for (const line of storageCheckLines(check)) this.log(line);
    return check;
  }

  private async followToEnd(site: string): Promise<MoveView | null> {
    const { move } = await this.followMoveOf(site);
    if (move === null) return null;
    for (const line of moveEndLines(site, move, await this.moveResult(site, move))) this.log(line);
    return move;
  }
}

// `foliwake site storage --site <id>`: where the site's releases are kept, its move and its old copy
// (core sites.storageSummary, sites.storageMove; --check: sites.checkStorage).
import { Flags } from '@oclif/core';

import type { MoveView, StorageCheck } from '../../core-types.js';
import { storageCheckLines, summaryLines } from '../../render/storage.js';
import { moveLines } from '../../render/storage-move.js';
import { StorageCommand } from '../../storage-command.js';

/** With --wait, a move that ends done or cancelled is a success; one that stops, fails or stalls is not. */
const WAIT_OK_STATES: MoveView['state'][] = ['done', 'cancelled'];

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
    wait: Flags.boolean({
      description:
        'follow an unfinished move until it ends or stops, with its progress; exit 1 unless it ends done or cancelled',
    }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(SiteStorage);
    const { site } = await this.siteInput(flags.site);
    const check = flags.check ? await this.checkNow(site) : undefined;
    const waited = flags.wait ? await this.waitForMove(site) : null;
    const move = waited ? waited.move : await this.currentMove(site);
    const summary = await this.core.sites.storageSummary({ site });
    for (const line of summaryLines(summary)) this.log(line);
    if (waited === null && move !== null) for (const line of moveLines(move)) this.log(line);
    process.exitCode = check?.ok === false || waited?.ok === false ? 1 : 0;
    return { ...(check ? { check } : {}), summary, move };
  }

  private async checkNow(site: string): Promise<StorageCheck> {
    const check = await this.core.sites.checkStorage({ site });
    for (const line of storageCheckLines(check)) this.log(line);
    return check;
  }

  /** --wait: the move followed to its end; one that has already ended is judged as it is. */
  private async waitForMove(site: string): Promise<{ move: MoveView | null; ok: boolean }> {
    const outcome = await this.followMoveOf(site);
    const ok = await this.reportOutcome(site, outcome, WAIT_OK_STATES);
    return { move: outcome.view, ok };
  }
}

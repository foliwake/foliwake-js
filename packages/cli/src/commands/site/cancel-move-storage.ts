// `foliwake site cancel-move-storage --site <id>`: cancel a stopped or failed storage move before its switch
// (core sites.cancelStorageMove). What it copied to the new storage is deleted; the site keeps its storage.
import { Flags } from '@oclif/core';

import type { CancelMoveResult, Operation } from '../../core-types.js';
import { cancelResultLines, unfinishedLines } from '../../render/storage-move.js';
import { StorageCommand } from '../../storage-command.js';

export default class SiteCancelMoveStorage extends StorageCommand {
  static description =
    "Cancel a site's stopped or failed storage move before its switch: the files it copied to the new storage " +
    'are deleted and the site keeps its storage. After the switch, move back instead (`site move-storage ' +
    "--back`). Asks once (the installation's owner only; core sites.cancelStorageMove)";

  static examples = [
    '<%= config.bin %> site cancel-move-storage --site my-site',
    '<%= config.bin %> site cancel-move-storage --site my-site --yes --json',
  ];

  static flags = {
    ...StorageCommand.siteFlags,
    yes: Flags.boolean({ description: 'cancel without a question (needed without a terminal)' }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(SiteCancelMoveStorage);
    const { site } = await this.siteInput(flags.site);
    const move = await this.requireMove(site);
    if (!flags.yes) await this.askYes(`Cancel storage move ${move.id} and delete what it copied?`, '--yes');
    const accepted = await this.core.sites.cancelStorageMove({ site, move: move.id });
    const operation = await this.follow(accepted, { wait: false, waitTimeout: undefined });
    for (const line of this.endLines(operation)) this.log(line);
    process.exitCode = operation.state === 'succeeded' ? 0 : 1;
    return operation;
  }

  private endLines(operation: Operation): string[] {
    if (operation.state === 'succeeded') return cancelResultLines(operation.result as CancelMoveResult);
    return unfinishedLines(operation, 'The cancel', 'site cancel-move-storage');
  }
}

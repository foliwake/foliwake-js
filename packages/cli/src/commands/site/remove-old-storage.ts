// `foliwake site remove-old-storage --site <id>`: delete the old copy the last storage move kept, after its plan
// and the typed site id (core sites.removePreviousStoragePlan, sites.removePreviousStorage).
import { Flags } from '@oclif/core';

import type { Operation, RemoveOldStorageResult } from '../../core-types.js';
import { removePlanLines, removeResultLines, unfinishedLines } from '../../render/storage-move.js';
import { StorageCommand } from '../../storage-command.js';

export default class SiteRemoveOldStorage extends StorageCommand {
  static description =
    'Delete the old copy the last storage move of a site kept, every file of it. Prints what is deleted first ' +
    "and asks for the site id; the site and its current storage are not touched (the installation's owner " +
    'only; core sites.removePreviousStorage)';

  static examples = [
    '<%= config.bin %> site remove-old-storage --site my-site --dry-run',
    '<%= config.bin %> site remove-old-storage --site my-site',
    '<%= config.bin %> site remove-old-storage --site my-site --confirm my-site --json',
  ];

  static flags = {
    ...StorageCommand.siteFlags,
    confirm: Flags.string({
      description: 'the site id, typed again: confirms the removal without a question (needed without a terminal)',
    }),
    'dry-run': Flags.boolean({ description: 'print what would be deleted and change nothing' }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(SiteRemoveOldStorage);
    const { site } = await this.siteInput(flags.site);
    const plan = await this.core.sites.removePreviousStoragePlan({ site });
    for (const line of removePlanLines(plan)) this.log(line);
    if (flags['dry-run'] || plan.problem !== null) {
      process.exitCode = plan.problem === null ? 0 : 1;
      return plan;
    }
    const confirm =
      flags.confirm ?? (await this.askSiteId(plan.confirm, 'to delete its old copy', '--confirm <site-id>'));
    const accepted = await this.core.sites.removePreviousStorage({ site, confirm, previous: plan.previous.move });
    const operation = await this.follow(accepted, { wait: false, waitTimeout: undefined });
    for (const line of this.endLines(operation)) this.log(line);
    process.exitCode = operation.state === 'succeeded' ? 0 : 1;
    return operation;
  }

  private endLines(operation: Operation): string[] {
    if (operation.state === 'succeeded') return removeResultLines(operation.result as RemoveOldStorageResult);
    return unfinishedLines(operation, 'The removal', 'site remove-old-storage');
  }
}

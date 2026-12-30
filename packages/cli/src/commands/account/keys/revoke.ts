import { Args } from '@oclif/core';

import { CoreCommand } from '../../../core-command.js';

export default class AccountKeysRevoke extends CoreCommand {
  static description =
    'Revoke a key at once: a CI key of an organisation you administer (ci_…), or one of your signed-in ' +
    'computers (key_…). It cannot be undone, so it asks first (core account.keys.revoke)';

  static examples = [
    '<%= config.bin %> account keys revoke ci_0123456789abcdef',
    '<%= config.bin %> account keys revoke ci_0123456789abcdef --yes   # scripts',
  ];

  static args = { key: Args.string({ description: 'the key ID, as `account keys list` shows it', required: true }) };

  static flags = { ...CoreCommand.configFlag, ...CoreCommand.yesFlag };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AccountKeysRevoke);
    if (!(await this.agreed(flags.yes, `Revoke ${args.key}? What uses it stops working at once.`))) return null;
    await this.core.account.keys.revoke({ key: args.key });
    this.log(`Revoked ${args.key}; it no longer works.`);
    return { revoked: args.key };
  }
}

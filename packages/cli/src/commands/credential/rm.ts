import { Args } from '@oclif/core';

import { CoreCommand } from '../../core-command.js';
import { credentialRemoveLines } from '../../render/credentials.js';

export default class CredentialRm extends CoreCommand {
  static description =
    "Removes a stored credential (the installation's owner); refused while a source uses it. Its value is gone " +
    'then, so it asks first (core credentials.remove)';

  static examples = [
    '<%= config.bin %> credential rm OLD_DRIVE_KEY',
    '<%= config.bin %> credential rm OLD_DRIVE_KEY --yes   # scripts',
  ];

  static args = {
    name: Args.string({ description: 'the credential name, such as GOOGLE_SA_KEY', required: true }),
  };

  static flags = { ...CoreCommand.configFlag, ...CoreCommand.yesFlag };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(CredentialRm);
    if (!(await this.agreed(flags.yes, `Remove the stored value of ${args.name} for good?`))) return null;
    const answer = await this.core.credentials.remove({ name: args.name });
    for (const line of credentialRemoveLines(answer)) this.log(line);
    return answer;
  }
}

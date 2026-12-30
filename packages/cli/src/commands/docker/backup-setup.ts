import { Args } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerBackupSetup extends DockerCommand {
  static description = [
    'Set up encrypted copies of an instance in a bucket of its own.',
    'It asks for the bucket, its key and the public keys, tries them, and keeps them in `backup.env` (0600) beside the',
    'settings of the instance.',
    'Without a terminal they come from FOLIWAKE_BACKUP_ENDPOINT, _REGION, _BUCKET, _ACCESS_KEY_ID, _SECRET_ACCESS_KEY,',
    '_RECIPIENTS (public keys of age, with commas) and _INSTANCE in the environment; what is not given stays as it is.',
    'Secrets are never flags. Make the keys on another computer: a private key must never be on this server.',
    'Only settings that work are saved. Exit code 1: a backup would fail with these, and what was there is as it was.',
  ].join('\n');

  static examples = ['<%= config.bin %> docker backup-setup', '<%= config.bin %> docker backup-setup staging'];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerBackupSetup);
    const { checkPlatform } = await import('../../docker/remote/backup-env.js');
    checkPlatform();
    const ctx = await this.dockerContext(flags.interactive);
    const { runBackupSetup } = await import('../../docker/remote/setup.js');
    process.exitCode = await this.withInstance(ctx, args.name, 'backup-setup', { allowDataOnly: true }, (instance) =>
      runBackupSetup(ctx, instance),
    );
  }
}

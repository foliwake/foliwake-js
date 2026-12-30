import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerBackupStatus extends DockerCommand {
  static description = [
    'The age of the last good encrypted copy of an instance, one that was uploaded and read back.',
    'It is known from the state on this computer; --bucket asks the bucket whether the copy is still there.',
    'Exit code 1: there is none, it is older than --max-age, or its state is not known.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker backup-status',
    '<%= config.bin %> docker backup-status staging --bucket --json',
  ];

  static enableJsonFlag = true;

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  static flags = {
    bucket: Flags.boolean({ description: 'ask the bucket' }),
    'max-age': Flags.integer({ description: 'the hours after which a copy is too old (default: 30)', min: 1 }),
  };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(DockerBackupStatus);
    const ctx = await this.remoteContext(flags.interactive);
    const instance = await this.instance(ctx, args.name, { allowDataOnly: true });
    const { backupStatus, statusText } = await import('../../docker/remote/status.js');
    const { bucket, 'max-age': maxAgeHours } = flags;
    const status = await backupStatus(ctx, instance, { bucket, maxAgeHours });
    this.log(`${instance.name}: ${statusText(status)}`);
    if (status.verdict !== 'good') process.exitCode = 1;
    return status;
  }
}

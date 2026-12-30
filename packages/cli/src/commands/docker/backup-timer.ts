import { Args } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerBackupTimer extends DockerCommand {
  static description = [
    'Print a systemd timer and a cron line that run `docker backup --to-remote` every night; nothing is installed.',
    'They name the programs and folders of this computer by their absolute paths.',
  ].join('\n');

  static examples = ['<%= config.bin %> docker backup-timer'];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerBackupTimer);
    const ctx = await this.remoteContext(flags.interactive);
    const instance = await this.instance(ctx, args.name, { allowDataOnly: true });
    const { runBackupTimer } = await import('../../docker/remote/timer.js');
    process.exitCode = await runBackupTimer(ctx, instance.name);
  }
}

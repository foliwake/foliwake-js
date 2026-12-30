import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerBackup extends DockerCommand {
  static description = [
    'Back up an instance to one .tar.gz on this computer: its data, its settings and which image ran.',
    'With --include also other files. `docker restore` brings the instance back from it, on a new computer too.',
    "The server keeps running. The archive holds the server's secrets and is not encrypted: it is private (0600); keep",
    'it so. A bucket on S3 or R2 is not in it. With an older Foliwake image, or when the settings are not on this',
    'computer, it holds the data alone: the command says so and exits 1.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker backup',
    '<%= config.bin %> docker backup staging --out ./staging.tar.gz',
    '<%= config.bin %> docker backup --include /etc/caddy/Caddyfile --include ./cms-dump.sql',
  ];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  static flags = {
    out: Flags.string({
      description: 'the archive to write (default: ~/.config/foliwake/docker/<name>/backups/<name>-<time>.tar.gz)',
    }),
    include: Flags.string({
      description:
        'a file of this computer to take along, such as a proxy configuration or a finished dump (repeatable)',
      multiple: true,
      multipleNonGreedy: true,
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerBackup);
    const ctx = await this.dockerContext(flags.interactive);
    const { runBackup } = await import('../../docker/backup.js');
    process.exitCode = await this.withInstance(ctx, args.name, 'backup', { allowDataOnly: true }, (instance) =>
      runBackup(ctx, instance, flags.out, flags.include),
    );
  }
}

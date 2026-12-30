import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerBackup extends DockerCommand {
  static description = [
    'Back up an instance to one .tar.gz on this computer: its data, its settings and which image ran.',
    'With --include also other files. `docker restore` brings the instance back from it, on a new computer too.',
    "The server keeps running. The archive holds the server's secrets and is not encrypted: it is private (0600); keep",
    'it so. A bucket on S3 or R2 is not in it. With an older Foliwake image, or when the settings are not on this',
    'computer, it holds the data alone: the command says so and exits 1.',
    'With --to-remote an encrypted copy also goes to the bucket that `docker backup-setup` was told, and is read back.',
    'Exit code 0 then means that this new copy is good and recorded; for anything else it is 1 or 2.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker backup',
    '<%= config.bin %> docker backup staging --out ./staging.tar.gz',
    '<%= config.bin %> docker backup --include /etc/caddy/Caddyfile --include ./cms-dump.sql',
    '<%= config.bin %> docker backup --to-remote --keep-local 7',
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
    'to-remote': Flags.boolean({ description: 'also send an encrypted copy to the bucket (`docker backup-setup`)' }),
    'keep-local': Flags.integer({
      description:
        'once the copy is good, keep only so many of the archives that --to-remote made in the default place on ' +
        'this computer; one whose copy was not verified is never deleted (default: all)',
      min: 1,
      dependsOn: ['to-remote'],
      exclusive: ['out'],
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerBackup);
    const { out, include, interactive } = flags;
    const isRemote = flags['to-remote'];
    const ctx = await (isRemote ? this.remoteContext(interactive) : this.dockerContext(interactive));
    const { runBackup } = await import('../../docker/backup.js');
    const { runRemoteBackup } = await import('../../docker/remote/send.js');
    process.exitCode = await this.withInstance(ctx, args.name, 'backup', { allowDataOnly: true }, (instance) =>
      isRemote
        ? runRemoteBackup(ctx, instance, { out, include, keepLocal: flags['keep-local'] })
        : runBackup(ctx, instance, out, include),
    );
  }
}

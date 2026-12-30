import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';
import { yesFlag } from '../../terminal.js';

export default class DockerRemove extends DockerCommand {
  static description = [
    "Stop and remove an instance's containers and network, and its settings on this computer. The data " +
      'volume is kept unless --delete-data (then the name is typed to confirm, or --yes without a terminal).',
    'Backups in the default place stay. A kept volume shows in `docker list` as "data only"; ' +
      '`docker install <name>` offers to reuse it.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker remove staging',
    '<%= config.bin %> docker remove staging --yes',
    '<%= config.bin %> docker remove staging --delete-data --yes',
  ];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  static flags = {
    'delete-data': Flags.boolean({
      description: 'also delete its volumes: sites, accounts, storage (cannot be undone)',
    }),
    ...yesFlag('do not ask; required without a terminal'),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerRemove);
    const ctx = await this.dockerContext(flags.interactive);
    const { runRemove } = await import('../../docker/remove.js');
    const request = { deleteData: flags['delete-data'] ? true : undefined, yes: flags.yes };
    process.exitCode = await this.withInstance(ctx, args.name, 'remove', { allowDataOnly: true }, (instance) =>
      runRemove(ctx, instance, request),
    );
  }
}

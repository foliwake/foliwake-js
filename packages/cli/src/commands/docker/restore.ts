import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';
import { yesFlag } from '../../terminal.js';

export default class DockerRestore extends DockerCommand {
  static description = [
    'Bring an instance back from a `docker backup` archive, and leave its server stopped.',
    'Where nothing of the instance is, its data and its settings come from the archive. Where it is, only its data is',
    'restored and its settings stay: it must be stopped, and its present data needs --replace (confirmed by typing the',
    'name, or by --yes without a terminal). To take the settings of the archive too, remove the instance with its data',
    'first.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker restore --from ./foliwake.tar.gz',
    '<%= config.bin %> docker restore staging --from ./staging.tar.gz --replace',
  ];

  static args = {
    name: Args.string({
      description:
        'instance name (default: the one the archive is of; for an archive of the data alone the only instance)',
    }),
  };

  static flags = {
    from: Flags.string({ description: 'the archive `docker backup` wrote', required: true }),
    replace: Flags.boolean({ description: 'put the backup in the place of the data that is there (cannot be undone)' }),
    image: Flags.string({
      description: 'the image that restores (default: the one the backup is of); a newer one can too',
    }),
    ...yesFlag('do not ask before --replace; required without a terminal'),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerRestore);
    const ctx = await this.dockerContext(flags.interactive);
    const { restoreName, runRestore, withArchive } = await import('../../docker/restore.js');
    const { withInstanceLock } = await import('../../docker/instance-lock.js');
    const { findInstance } = await import('../../docker/instance.js');
    process.exitCode = await withArchive(ctx, flags.from, async (archive) => {
      const name = await restoreName(ctx, args.name, archive);
      return withInstanceLock(ctx, name, 'restore', async () =>
        runRestore(ctx, await findInstance(ctx, name), archive, flags),
      );
    });
  }
}

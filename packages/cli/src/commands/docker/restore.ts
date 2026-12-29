import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerRestore extends DockerCommand {
  static description = [
    'Bring an instance back from a `docker backup` archive. The server is left stopped, and must be stopped before.',
    'Where the instance is not on this computer, its data and its settings come from the archive. Where it is, only its',
    'data is restored: an empty volume takes it as it is, one with data needs --replace (its data is deleted first).',
    'Its present settings stay unless --settings. What is replaced is confirmed by typing the name, or by --yes without',
    'a terminal.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker restore --from ./foliwake.tar.gz',
    '<%= config.bin %> docker restore staging --from ./staging.tar.gz --replace',
    '<%= config.bin %> docker restore staging --from ./staging.tar.gz --replace --settings --yes',
  ];

  static args = {
    name: Args.string({
      description:
        'instance name (default: the one the archive is of; for an archive of the data alone the only instance)',
    }),
  };

  static flags = {
    from: Flags.string({ description: 'the archive `docker backup` wrote', required: true }),
    replace: Flags.boolean({ description: 'delete the data the volume holds first (cannot be undone)' }),
    settings: Flags.boolean({
      description: "put the archive's .env and compose.yaml in place of the instance's present ones",
    }),
    image: Flags.string({
      description: 'the image that restores (default: the one the backup is of); a newer one can too',
    }),
    yes: Flags.boolean({ description: 'do not ask before --replace or --settings; required without a terminal' }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerRestore);
    const ctx = await this.dockerContext(flags.interactive);
    const { openArchive, restoreName, runRestore } = await import('../../docker/restore.js');
    const { withInstanceLock } = await import('../../docker/instance-lock.js');
    const { findInstance } = await import('../../docker/instance.js');
    const archive = await openArchive(flags.from);
    const name = await restoreName(ctx, args.name, archive);
    process.exitCode = await withInstanceLock(ctx, name, 'restore', async () =>
      runRestore(ctx, await findInstance(ctx, name), flags, archive),
    );
  }
}

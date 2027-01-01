import { Args, Flags } from '@oclif/core';

import type { DockerContext } from '../../docker/context.js';
import type { Archive, RestoreRequest } from '../../docker/restore.js';
import { DockerCommand } from '../../docker-command.js';
import { yesFlag } from '../../terminal.js';

interface RestoreFlags extends RestoreRequest {
  from?: string;
  'from-remote'?: string;
  identity?: string;
  copy?: string;
}

export default class DockerRestore extends DockerCommand {
  static description = [
    'Bring an instance back from a `docker backup` archive, and leave its server stopped.',
    'Where nothing of the instance is, its data and its settings come from the archive. Where it is, only its data is',
    'restored and its settings stay: it must be stopped, and its present data needs --replace (confirmed by typing the',
    'name, or by --yes without a terminal). To take the settings of the archive too, remove the instance with its data',
    'first.',
    'With --from-remote the archive is an encrypted copy from the bucket. That needs `backup.env` and the file of one',
    'private key, also on a new computer. Only the program `age` in a helper container reads the key, and the',
    'decrypted archive is deleted at the end.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker restore --from ./foliwake.tar.gz',
    '<%= config.bin %> docker restore staging --from ./staging.tar.gz --replace',
    '<%= config.bin %> docker restore --from-remote ./backup.env --identity ./backup-key-1.txt',
  ];

  static args = {
    name: Args.string({
      description:
        'instance name (default: the one the archive is of; for an archive of the data alone the only instance)',
    }),
  };

  static flags = {
    from: Flags.string({ description: 'the archive `docker backup` wrote', exactlyOne: ['from', 'from-remote'] }),
    'from-remote': Flags.string({
      description:
        '`backup.env`: fetch the last good copy from its bucket, or, when the bucket has no record of one, the ' +
        'newest by its name, which is said (never with --replace --yes); its key only has to read',
      dependsOn: ['identity'],
    }),
    identity: Flags.string({
      description: 'with --from-remote: the file of the private key',
      dependsOn: ['from-remote'],
    }),
    copy: Flags.string({
      description: 'with --from-remote: another copy, by its name in the bucket (`<instance>/daily/…`)',
      dependsOn: ['from-remote'],
    }),
    replace: Flags.boolean({ description: 'put the backup in the place of the data that is there (cannot be undone)' }),
    image: Flags.string({
      description:
        'the image that restores (default: the one the backup is of); a newer one can too. With --from-remote it ' +
        'also fetches',
    }),
    ...yesFlag('do not ask before --replace; required without a terminal'),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerRestore);
    const { interactive } = flags;
    const isRemote = flags['from-remote'] !== undefined;
    const ctx = await (isRemote ? this.remoteContext(interactive) : this.dockerContext(interactive));
    const { restoreName, runRestore } = await import('../../docker/restore.js');
    const { withInstanceLock } = await import('../../docker/instance-lock.js');
    const { findInstance } = await import('../../docker/instance.js');
    const restore = async (archive: Archive): Promise<number> => {
      const name = await restoreName(ctx, args.name, archive);
      return withInstanceLock(ctx, name, 'restore', async () =>
        runRestore(ctx, await findInstance(ctx, name), archive, flags),
      );
    };
    process.exitCode = await this.withArchive(ctx, args.name, flags, restore);
  }

  /** Runs `restore` with the archive of the flags: a file here, or a copy from the bucket. */
  private async withArchive(
    ctx: DockerContext,
    name: string | undefined,
    flags: RestoreFlags,
    restore: (archive: Archive) => Promise<number>,
  ): Promise<number> {
    const { from, 'from-remote': settings, identity, copy, replace, image, yes } = flags;
    if (settings === undefined || identity === undefined) {
      const { withArchive } = await import('../../docker/restore.js');
      return withArchive(ctx, String(from), restore);
    }
    const { withFetchedArchive } = await import('../../docker/remote/fetch.js');
    return withFetchedArchive(ctx, name, { settings, identity, copy, replace, image, yes }, restore);
  }
}

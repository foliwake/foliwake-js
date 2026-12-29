import { Args } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerCompare extends DockerCommand {
  static description = [
    'Compare what an instance knows of each site with its bucket: the live and the preview release. It only reads.',
    'For an instance that was restored from a backup, before it is started. Exit code 1: something differs or cannot be',
    'read.',
  ].join('\n');

  static examples = ['<%= config.bin %> docker compare', '<%= config.bin %> docker compare staging'];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerCompare);
    const ctx = await this.dockerContext(flags.interactive);
    const { runCompare } = await import('../../docker/compare.js');
    process.exitCode = await this.withInstance(ctx, args.name, 'compare', { allowDataOnly: true }, (instance) =>
      runCompare(ctx, instance),
    );
  }
}

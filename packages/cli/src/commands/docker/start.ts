import { Args } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerStart extends DockerCommand {
  static description = 'Start a stopped instance, or one that `docker restore` has brought back';

  static examples = ['<%= config.bin %> docker start', '<%= config.bin %> docker start staging'];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerStart);
    const ctx = await this.dockerContext(flags.interactive);
    const { runLifecycle } = await import('../../docker/lifecycle.js');
    const { startRestored } = await import('../../docker/start.js');
    process.exitCode = await this.withInstance(ctx, args.name, 'start', { allowRestored: true }, (instance) =>
      instance.containers.length > 0 ? runLifecycle(ctx, instance, 'start') : startRestored(ctx, instance),
    );
  }
}

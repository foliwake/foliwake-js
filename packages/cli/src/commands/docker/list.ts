import { DockerCommand } from '../../docker-command.js';

export default class DockerList extends DockerCommand {
  static description =
    'Foliwake instances on this Docker engine, found by their labels (removed ones whose data was kept: "data only")';

  static examples = ['<%= config.bin %> docker list', '<%= config.bin %> docker list --json'];

  static enableJsonFlag = true;

  async run(): Promise<unknown> {
    const { flags } = await this.parse(DockerList);
    const ctx = await this.dockerContext(flags.interactive);
    const { discoverInstances } = await import('../../docker/instance.js');
    const { listLines, summarize } = await import('../../docker/report.js');
    const { hasSettings } = await import('../../docker/settings-files.js');
    const summaries = (await discoverInstances(ctx)).map(summarize);
    const restored = summaries.map(({ name }) => name).filter((name) => hasSettings(ctx.env, name));
    for (const line of listLines(summaries, new Set(restored))) this.log(line);
    return { instances: summaries };
  }
}

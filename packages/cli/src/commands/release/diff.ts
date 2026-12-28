// `foliwake release diff`: how the current preview differs from live, before it is published (core channels.changes
// with `detail`; ../../release-diff/release-diff.ts). It reads only.
import { Flags } from '@oclif/core';

import { CoreCommand } from '../../core-command.js';
import { exitOf, releaseDiff } from '../../release-diff/release-diff.js';
import { releaseDiffLines } from '../../render/release-diff.js';

export default class ReleaseDiff extends CoreCommand {
  static description =
    'How the current preview differs from live, before you publish it: first what pages would lose, then the pages ' +
    'that are new, changed, moved or only on live, with their pictures and files, and how to publish. Changes ' +
    'nothing. Exit 1 when it could not be compared, or only in part (core channels.changes)';

  static examples = [
    '<%= config.bin %> release diff',
    '<%= config.bin %> release diff --page /lessons/signs   # that page alone, nothing cut',
    '<%= config.bin %> release diff --json --exit-code   # scripts: exit 2 when there are warnings',
  ];

  static flags = {
    ...CoreCommand.siteFlags,
    page: Flags.string({
      helpValue: 'address|id',
      description: 'only this page: its address in the preview or on live (/lessons/signs), or its id',
    }),
    'exit-code': Flags.boolean({
      description: 'exit 2 when everything was compared and there are warnings (default: exit 0 then)',
    }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(ReleaseDiff);
    const { site } = await this.siteInput(flags.site);
    const isLinked = (await this.linkedSite()) === site;
    const diff = await releaseDiff(this.core, { site, page: flags.page, isLinked });
    if (!this.jsonEnabled()) for (const line of releaseDiffLines(diff)) this.log(line);
    process.exitCode = exitOf(diff, flags['exit-code']);
    return diff;
  }
}

import { Flags } from '@oclif/core';
import { CoreCommand } from '../../core-command.js';
import { oneLine } from '../../lib/plain-text.js';
import { allFlag, channelFlag, countOf, exitFlag, sample, writeRedirectJson } from '../../redirects/display.js';
import { list } from '../../redirects/read.js';

export default class RedirectsList extends CoreCommand {
  static description = 'List released rules or compare live with preview.';
  static examples = ['<%= config.bin %> redirects list --changes --find news'];
  static flags = {
    ...CoreCommand.siteFlags,
    channel: channelFlag,
    all: allFlag,
    'exit-code': exitFlag('if --changes finds any matching changes'),
    changes: Flags.boolean({ exclusive: ['channel'], description: 'show additions, replacements and removals' }),
    find: Flags.string({ description: 'match part of the source or destination, case sensitive' }),
  };

  protected logJson = writeRedirectJson;

  async run() {
    const { flags } = await this.parse(RedirectsList);
    const { site } = await this.siteInput(flags.site);
    const channel = flags.changes ? 'changes' : (flags.channel ?? 'preview');
    const result = await list(this.core, { site, channel, find: flags.find }, flags.all || this.jsonEnabled());
    if (!this.jsonEnabled()) {
      const { total, live, preview } = result;
      this.log(
        oneLine(
          `Redirects (${channel}), ${countOf(total, 'row')}. Live ${live ?? 'none'}, preview ${preview ?? 'none'}.`,
        ),
      );
      for (const line of sample(result.rows, total, flags.all)) this.log(line);
    }
    process.exitCode = flags['exit-code'] && flags.changes && result.total ? 2 : 0;
    return result;
  }
}

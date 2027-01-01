import { CoreCommand } from '../../core-command.js';
import { oneLine } from '../../lib/plain-text.js';
import { allFlag, channelFlag, countsOf, exitFlag, sample, writeRedirectJson } from '../../redirects/display.js';
import { check } from '../../redirects/read.js';
import { refreshTable } from '../../redirects/review.js';

export default class RedirectsCheck extends CoreCommand {
  static description = "Check the server's selected source tables against a release. Exit 1 for a refused table.";
  static examples = ['<%= config.bin %> redirects check --all'];
  static flags = {
    ...CoreCommand.siteFlags,
    channel: channelFlag,
    all: allFlag,
    'exit-code': exitFlag('if an accepted table leaves rows out'),
  };

  protected logJson = writeRedirectJson;

  async run() {
    const { flags } = await this.parse(RedirectsCheck);
    const { site } = await this.siteInput(flags.site);
    const channel = flags.channel ?? 'preview';
    const result = await check(this.core, { site, channel }, flags.all || this.jsonEnabled());
    if (!this.jsonEnabled()) {
      const { release, configured, accepted } = result;
      this.log(oneLine(`Redirects for ${site} against ${channel} ${release}`));
      if (!configured) this.log('No redirect table is configured.');
      this.log(countsOf(result));
      if (!accepted) this.log('The table was refused.');
      if (result.message) this.log(oneLine(result.message));
      for (const line of sample(result.problems, result.total, flags.all)) this.log(line);
      for (const skip of result.skipped) this.log(oneLine(`Skipped ${skip.stage}. ${skip.reason}`));
      if (!accepted) this.log(refreshTable);
    }
    process.exitCode = !result.accepted ? 1 : flags['exit-code'] && result.omitted ? 2 : 0;
    return result;
  }
}

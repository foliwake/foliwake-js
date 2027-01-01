// `foliwake project unpublish` (project-publish.ts).
import { Args, Flags } from '@oclif/core';

import { CliCommand } from '../../cli-command.js';
import { terminalConfirm, yesFlag } from '../../terminal.js';

export default class ProjectUnpublish extends CliCommand {
  static summary = 'Take the pages of the given files and folders off live';

  static description =
    `In a folder linked to a site: the pages of the given files or folders under content/ go off ` +
    `live, if live is still the release read just before (or --expect). Lists them and asks in a terminal; --yes ` +
    `for scripts. --json answers what happened in outcome.`;

  static examples = ['<%= config.bin %> project unpublish content/old.md'];

  static enableJsonFlag = true;

  static strict = false;

  static args = {
    paths: Args.string({ description: 'files or folders under content/', required: true }),
  };

  static flags = {
    expect: Flags.string({ description: 'the live release you saw (sr_…); default: live as it is now' }),
    ...yesFlag('do not ask (scripts)'),
  };

  async run(): Promise<unknown> {
    const { argv, flags } = await this.parse(ProjectUnpublish);
    const { unpublishProject } = await import('../../project-publish.js');
    const { commandIO } = await import('../../command-io.js');
    const json = this.jsonEnabled();
    (await import('../../project-folder.js')).announceLinkedSite();
    const outcome = await unpublishProject(
      {
        cwd: process.cwd(),
        env: process.env,
        paths: argv as string[],
        expect: flags.expect,
        yes: flags.yes,
        confirm: terminalConfirm({ json }),
      },
      commandIO((text) => this.log(text), json),
    );
    const { exit, ...answer } = outcome;
    process.exitCode = exit;
    return answer;
  }
}

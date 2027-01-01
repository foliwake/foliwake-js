// `foliwake project publish` (project-publish.ts), and `foliwake publish` in a linked folder.
import { Args, Flags } from '@oclif/core';

import { CliCommand } from '../../cli-command.js';
import { writeRedirectJson } from '../../redirects/display.js';
import { reviewFlags } from '../../redirects/review.js';
import { projectErrorJson } from '../../remote/core-failure.js';
import { terminalConfirm, yesFlag } from '../../terminal.js';

export default class ProjectPublish extends CliCommand {
  static summary = 'Publish the pages your last preview changed (or the pages of the given files and folders) to live';

  static description =
    `With --redirects, review and publish only the table and any pages you name, using live code. ` +
    `In a folder linked to a site: with no paths, the pages the last \`foliwake preview\` of ` +
    `this folder changed, refused when the preview changed since; with paths (files or folders under content/), ` +
    `their pages; --page names a page by its id or address, also one that has no file here. Lists them and asks in ` +
    `a terminal; --yes for scripts. --expect sr_… publishes a preview you reviewed elsewhere. When ` +
    `the preview was built with new site code (the last commit's styles, scripts or blocks, not live yet), that code ` +
    `goes live with the pages in one release, which one \`release rollback\` undoes: the one question names both, ` +
    `and scripts pass --yes --with-code (--yes alone refuses). That release takes every live page as the sources ` +
    `have it, so it is refused when you chose some pages and another live page has edits too. Code that a migration ` +
    `prepared waits in the preview: then the pages go live alone, also with --yes, unless you pass --with-code. ` +
    `--json answers what happened in outcome. In a linked folder, ` +
    `\`foliwake publish\` runs this command.`;

  static examples = [
    '<%= config.bin %> publish',
    '<%= config.bin %> publish --redirects',
    '<%= config.bin %> publish --page /news --redirects --all',
    '<%= config.bin %> publish content/index.md',
    '<%= config.bin %> publish content/lessons/ --yes',
    '<%= config.bin %> publish --page /lessons/signs',
    '<%= config.bin %> publish --yes --with-code',
  ];

  static enableJsonFlag = true;

  static strict = false;

  static args = {
    paths: Args.string({ description: 'files or folders under content/', required: false }),
  };

  static flags = {
    ...reviewFlags,
    expect: Flags.string({
      description: 'the preview release you reviewed (sr_…); default: the one the last `foliwake preview` here made',
    }),
    page: Flags.string({
      helpValue: 'id|address',
      description: 'publish this page: its id, or its address in the preview (may be given several times)',
      multiple: true,
      multipleNonGreedy: true,
    }),
    ...yesFlag('do not ask (scripts)'),
    'with-code': Flags.boolean({
      exclusive: ['redirects'],
      description: "also release the preview's new site code (styles, scripts, blocks), in one release with the pages",
    }),
  };

  protected toErrorJson(error: unknown) {
    return projectErrorJson(error);
  }

  async run(): Promise<unknown> {
    const { argv, flags } = await this.parse(ProjectPublish);
    if (flags.redirects) this.logJson = writeRedirectJson;
    const { publishProject } = await import('../../project-publish.js');
    const { commandIO } = await import('../../command-io.js');
    const json = this.jsonEnabled();
    (await import('../../project-folder.js')).announceLinkedSite();
    await (await import('../../drafts-notice.js')).noticeDrafts();
    const outcome = await publishProject(
      {
        cwd: process.cwd(),
        env: process.env,
        paths: argv as string[],
        pages: flags.page,
        expect: flags.expect,
        yes: flags.yes,
        redirects: flags.redirects,
        acceptOmissions: flags['accept-omissions'],
        all: flags.all,
        withCode: flags['with-code'],
        confirm: terminalConfirm({ json }),
      },
      commandIO((text) => this.log(text), json),
    );
    process.exitCode = outcome.exit;
    const { exit: _exit, ...answer } = outcome;
    return answer;
  }
}

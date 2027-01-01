// `foliwake project preview`, and `foliwake preview` in a folder linked to a site
// (command-words.ts routes it here; project-preview.ts).
import { Args, Flags } from '@oclif/core';

import { CliCommand } from '../../cli-command.js';
import { redirectFlag } from '../../redirects/review.js';
import { projectErrorJson } from '../../remote/core-failure.js';
import { adviceWithTarget } from '../../media/restore-command.js';
import { readConnection } from '../../remote/connection.js';
import { nameOrigin } from '../../remote/servers.js';

export default class ProjectPreview extends CliCommand {
  static summary = "Preview this project's pages on its site's server (a folder linked with site create / site link)";

  static description =
    `With --redirects, refresh the table from the server's selected sources. Add --page IDs or paths for ` +
    `pages from those sources. No local files are sent in this mode. By default the command sends content/ ` +
    `and the last commit's code, builds the preview and prints its address. Commit changes outside content/ ` +
    `first. Tables go inline. Large data files and files named by pointers use the server's files API. ` +
    `In a linked folder, \`foliwake preview\` runs this command. ` +
    `Remembers the preview in .foliwake/last-preview.json. Files it does not send are named; --json lists them ` +
    `in notSent, and the problems of the pages in problems.`;

  static examples = [
    '<%= config.bin %> preview',
    '<%= config.bin %> preview --redirects',
    '<%= config.bin %> project preview --json',
  ];

  static enableJsonFlag = true;

  static strict = false;
  static args = { paths: Args.string({ description: 'with --redirects, also refresh these pages by file or folder' }) };

  static flags = {
    redirects: redirectFlag,
    page: Flags.string({
      multiple: true,
      multipleNonGreedy: true,
      dependsOn: ['redirects'],
      description: 'also refresh this page ID from the server copy',
    }),
    verbose: Flags.boolean({
      description: "when the server does not take the pages: also the attempt and the engine's own text",
    }),
  };

  async run(): Promise<unknown> {
    const { flags, argv } = await this.parse(ProjectPreview);
    if (!flags.redirects && argv.length)
      this.error('Use --redirects to select pages from server sources.', { exit: 2 });
    if (flags.redirects) {
      const { previewRedirects } = await import('../../project-preview.js');
      const { commandIO } = await import('../../command-io.js');
      const io = commandIO((text) => this.log(text), this.jsonEnabled());
      const { exit, ...answer } = await previewRedirects(process.cwd(), argv.map(String), flags.page ?? [], io);
      process.exitCode = exit;
      return answer;
    }
    const { previewProject } = await import('../../project-preview.js');
    const { commandIO } = await import('../../command-io.js');
    const json = this.jsonEnabled();
    const outcome = await previewProject(
      { cwd: process.cwd(), env: process.env, verbose: flags.verbose },
      commandIO((text) => this.log(text), json),
    );
    if (outcome.exit === 0) await (await import('../../drafts-notice.js')).noticeDrafts();
    const { exit, ...answer } = outcome;
    process.exitCode = exit;
    return answer;
  }

  protected toErrorJson(error: unknown) {
    return projectErrorJson(error);
  }

  protected toSuccessJson(result: unknown): unknown {
    const link = readConnection(process.cwd());
    const origin = link && nameOrigin(link.server);
    return link && origin ? adviceWithTarget(result, { origin, site: link.site }) : result;
  }

  async init(): Promise<void> {
    await super.init();
    const { announceLinkedSite } = await import('../../project-folder.js');
    announceLinkedSite();
  }
}

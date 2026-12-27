// `foliwake project preview`, and `foliwake preview` in a folder linked to a site
// (command-words.ts routes it here; project-preview.ts).
import { Command, Flags } from '@oclif/core';

import { adviceWithTarget } from '../../media/restore-command.js';
import { readConnection } from '../../remote/connection.js';
import { nameOrigin } from '../../remote/servers.js';

export default class ProjectPreview extends Command {
  static summary = "Preview this project's pages on its site's server (a folder linked with site create / site link)";

  static description =
    `Sends the pages, images and data files of content/ (committed or not) and the code of the last commit ` +
    `(components/, scripts/ and styles/ must be committed) to the site this folder is linked to, rebuilds the ` +
    `site's preview there and prints its address. Data files over 256 KiB and the files pointer files ` +
    `(<file>.ptr) name are stored through the server's files API first; the push carries their pointers. ` +
    `In a linked folder, \`foliwake preview\` runs this command. ` +
    `Remembers the preview in .foliwake/last-preview.json. Files it does not send are named; --json lists them ` +
    `in notSent, and the problems of the pages in problems.`;

  static examples = ['<%= config.bin %> preview', '<%= config.bin %> project preview --json'];

  static enableJsonFlag = true;

  static flags = {
    verbose: Flags.boolean({
      description: "when the server does not take the pages: also the attempt and the engine's own text",
    }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(ProjectPreview);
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

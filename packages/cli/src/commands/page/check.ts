import { formatDiagnostic } from '../../lib/diagnostics.js';
import { CoreCommand } from '../../core-command.js';
import { COMMAND } from '../../settings.js';

const INSTEAD = 'To check the pages of a site on a server: add --server <address>, or link this folder to the site.';

/** Said for a linked folder, whose files may have changed since. */
const AS_SENT =
  `Checked the pages as they were last sent to the server; \`${COMMAND} preview\` sends the ones of this folder.`;

export default class PageCheck extends CoreCommand {
  static summary = 'Validate all pages and components/components.json (core content.validate)';

  static description =
    'In a project folder (foliwake.config.json) that is not linked to a site, checks the files of the project, with ' +
    'the Foliwake engine: the one on this computer, else in Docker. With --server, FOLIWAKE_SERVER or in a linked ' +
    'folder, checks the pages the server has for the site; the output names both.';

  protected static readonly worksOnProject = true;

  static examples = [
    '<%= config.bin %> page check',
    '<%= config.bin %> page check --site a --content ./sample-content',
  ];

  static flags = { ...CoreCommand.siteFlags, ...CoreCommand.contentFlag, ...CoreCommand.inputFlag };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(PageCheck);
    if (this.onProject) return this.checkProject(flags.site);
    const input = await this.resolveInput(flags.input, async () => ({
      ...(await this.siteInput(flags.site)),
      input: { kind: 'workspace' as const },
    }));
    const result = await this.core.content.validate(input);
    this.noteProvisional(result.provisional);
    for (const diagnostic of result.diagnostics) this.log(formatDiagnostic(diagnostic));
    this.log(`${result.pages} page(s) checked: ${result.errors} error(s), ${result.warnings} warning(s).`);
    if (!this.local && this.target.from === 'connection') this.say(AS_SENT);
    if (result.errors > 0) process.exitCode = 1;
    return result;
  }

  /** The engine prints the result itself, as JSON too. */
  private async checkProject(site: string | undefined): Promise<undefined> {
    const { dockerExit, processDockerContext } = await import('../../docker/process-context.js');
    const { checkProjectInDocker } = await import('../../dev/project-check.js');
    try {
      process.exitCode = await checkProjectInDocker(processDockerContext(false), { args: this.argv, site });
    } catch (error) {
      const exit = dockerExit(error);
      if (!exit) throw error;
      if (this.jsonEnabled()) this.error(exit.message, { exit: exit.code });
      // Printed as they are: a wrap would break paths and flags.
      for (const line of [exit.message, INSTEAD]) this.say(line);
      process.exitCode = exit.code;
    }
  }
}

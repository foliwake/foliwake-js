import { formatDiagnostic } from '../../lib/diagnostics.js';
import { CoreCommand } from '../../core-command.js';
import { hasProjectFile } from '../../project-folder.js';
import { COMMAND } from '../../settings.js';

const INSTEAD = 'To check the pages of a site on a server: add --server <address>, or link this folder to the site.';

/** Said in a project folder: the files here may be others. */
const SERVER_COPY =
  `Checked the server's copy of the pages, not the files in this folder; \`${COMMAND} preview\` sends those.`;

export default class PageCheck extends CoreCommand {
  static summary = 'Validate all pages and components/components.json (core content.validate)';

  static description =
    'In a project folder (foliwake.config.json) that is not linked to a site, checks the files of the project, with ' +
    'the Foliwake engine: the one on this computer, else in Docker. With --server, FOLIWAKE_SERVER or in a linked ' +
    'folder, checks the copy of the pages on the server, not the files here; the output names the server and the site.';

  protected static readonly worksOnProject = true;

  static examples = [
    '<%= config.bin %> page check',
    '<%= config.bin %> page check --site a --content ./sample-content',
  ];

  static flags = { ...CoreCommand.siteFlags, ...CoreCommand.contentFlag, ...CoreCommand.inputFlag };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(PageCheck);
    if (this.onProject) return this.checkProject(flags);
    const input = await this.resolveInput(flags.input, async () => ({
      ...(await this.siteInput(flags.site)),
      input: { kind: 'workspace' as const },
    }));
    const result = await this.core.content.validate(input);
    this.noteProvisional(result.provisional);
    for (const diagnostic of result.diagnostics) this.log(formatDiagnostic(diagnostic));
    this.log(`${result.pages} page(s) checked: ${result.errors} error(s), ${result.warnings} warning(s).`);
    if (!this.local && (this.target.from === 'connection' || hasProjectFile())) this.say(SERVER_COPY);
    if (result.errors > 0) process.exitCode = 1;
    return result;
  }

  /** The project in this folder. With `--json` the engine's answer is returned and printed as any other. */
  private async checkProject(flags: { site?: string; input?: string }): Promise<object | undefined> {
    const { dockerExit, processDockerContext } = await import('../../docker/process-context.js');
    const { checkProjectInDocker } = await import('../../dev/project-check.js');
    const request = { args: this.argv, site: flags.site, input: flags.input, json: this.jsonEnabled() };
    try {
      const ctx = processDockerContext(false, request.json);
      const { exit, answer } = await checkProjectInDocker(ctx, request);
      process.exitCode = exit;
      return answer;
    } catch (error) {
      const exit = dockerExit(error);
      if (!exit) throw error;
      // Printed as they are: a wrap would break paths and flags.
      for (const line of [exit.message, INSTEAD]) this.say(line);
      process.exitCode = exit.code;
      return this.jsonEnabled() ? { error: { code: 'PROJECT_NOT_CHECKED', message: exit.message } } : undefined;
    }
  }
}

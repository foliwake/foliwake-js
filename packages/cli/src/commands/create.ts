// `foliwake create [<folder>]`: create-foliwake's new site frontend, then «Connect to a Foliwake server?»
// (`site create` or `site link` in the new folder). Reads no project configuration; only its last step reads
// this computer's sign-ins and may sign in, as `login` does.
import { Args, Flags } from '@oclif/core';
import type { CreateRequest, CreateResult } from 'create-foliwake';

import { CliCommand } from '../cli-command.js';
import { COMMAND } from '../settings.js';
import { insecureStorageFlag } from '../sign-in-flags.js';
import { mayAsk } from '../terminal.js';

interface ConnectFlags {
  'create-site': boolean;
  'link-site'?: string;
  relink: boolean;
  org?: string;
  connect?: boolean;
  /** Whether anybody can be asked, and may be. */
  interactive: boolean;
  'insecure-storage': boolean;
}

/** The last step may create the site (not --link-site, not --no-connect): its id must be one a server accepts. */
function mayCreateSite(flags: Pick<ConnectFlags, 'link-site' | 'connect'>): boolean {
  return flags['link-site'] === undefined && flags.connect !== false;
}

/** Where all questions of `create` are drawn, those of the connect step too. */
const STREAMS = { input: process.stdin, output: process.stdout };

export default class Create extends CliCommand {
  static summary = 'Create a new site frontend: blocks, styles, local pages, checks and workflows';

  static description =
    `Runs create-foliwake (\`npm create foliwake\`): asks in a terminal only for what the flags ` +
    `leave open; without a terminal (or with --no-interactive) it uses the defaults: folder foliwake-site, template ` +
    `minimal, no site id, no React, no Storybook, Git repository with a first commit.
The project is checked with @foliwake/site-check before anything is written.
A non-empty folder is refused unless you choose --overwrite or --keep-existing; .git is never touched.
At the end it can create or link the site on your Foliwake server (--create-site, --link-site, or a question).`;

  static examples = [
    '<%= config.bin %> create',
    '<%= config.bin %> create my-site',
    '<%= config.bin %> create my-site --template examples --site my-site --no-interactive',
    '<%= config.bin %> create my-australia --template australia',
    '<%= config.bin %> create my-site --react --storybook',
    '<%= config.bin %> create . --overwrite --no-git',
    '<%= config.bin %> create mytest --no-interactive --server http://localhost:8080 --create-site',
  ];

  static args = {
    folder: Args.string({
      description: 'folder of the new project (default: foliwake-site); "." for the current folder',
    }),
  };

  static flags = {
    template: Flags.string({
      description:
        'minimal: one page and one block (default); examples: two pages and three blocks, one with JavaScript; ' +
        'or the name of a demo of the Foliwake showroom, such as australia: downloaded from GitHub',
    }),
    site: Flags.string({
      description:
        'the site id on your Foliwake server, if you know it (the README uses it); empty: none. A site this ' +
        'command creates needs at most 12 lowercase letters, digits and single inner hyphens, starting with a ' +
        'letter; a folder name that does not fit is asked about (a valid id suggested), or refused without a terminal',
    }),
    react: Flags.boolean({
      allowNo: true,
      description:
        'add React support: React and ReactDOM vendored in scripts/vendor/ and the React example block poll; ' +
        'default: asked in a terminal, else no',
    }),
    storybook: Flags.boolean({
      allowNo: true,
      description: 'add Storybook for the blocks: .storybook/ and npm scripts; default: asked in a terminal, else no',
    }),
    install: Flags.boolean({
      allowNo: true,
      description: "install Storybook's npm packages; default: asked in a terminal after Storybook, else no",
    }),
    git: Flags.boolean({
      allowNo: true,
      description:
        'create a Git repository (branch main) and commit the project with your Git identity (default: yes); ' +
        'skipped inside an existing repository',
    }),
    overwrite: Flags.boolean({
      exclusive: ['keep-existing'],
      description: 'the folder is not empty: remove its files first (.git is kept)',
    }),
    'keep-existing': Flags.boolean({
      exclusive: ['overwrite'],
      description: 'the folder is not empty: add the project next to its files (refused if one would be replaced)',
    }),
    'create-site': Flags.boolean({
      exclusive: ['link-site'],
      description: 'at the end, create the site (id: --site, else the folder name) on your server, as `site create`',
    }),
    'link-site': Flags.string({
      exclusive: ['create-site'],
      description: 'at the end, link the project to this existing site on your Foliwake server, as `site link`',
    }),
    server: Flags.string({
      description:
        'the Foliwake server to connect to (origin, host, or `cloud`; default: $FOLIWAKE_SERVER, else asked ' +
        'in a terminal; without one, the only server you are signed in to — several are refused)',
    }),
    relink: Flags.boolean({
      description: 'with --create-site or --link-site in a folder already linked elsewhere: replace that link',
    }),
    org: Flags.string({
      dependsOn: ['create-site'],
      description: "with --create-site: the site's organisation (default: the only one where you may create sites)",
    }),
    connect: Flags.boolean({
      allowNo: true,
      description: '--no-connect: never ask «Connect to a Foliwake server?» (default: asked at the end in a terminal)',
    }),
    interactive: Flags.boolean({
      allowNo: true,
      description: 'ask for missing values (default: only when stdin and stdout are a terminal)',
    }),
    'insecure-storage': insecureStorageFlag(),
    help: Flags.help({ char: 'h' }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(Create);
    const interactive = mayAsk(flags.interactive, STREAMS);
    const server = await this.serverOf(flags.server);
    const linking = flags['create-site'] || flags['link-site'] !== undefined || server !== undefined;
    if (flags.connect === false && linking) {
      this.error('--no-connect conflicts with --create-site, --link-site and --server: choose one.', { exit: 2 });
    }
    const request: CreateRequest = {
      folder: args.folder,
      template: flags.template,
      site: flags.site,
      git: flags.git,
      storybook: flags.storybook,
      install: flags.install,
      react: flags.react,
      existing: flags.overwrite ? 'clear' : flags['keep-existing'] ? 'keep' : undefined,
      interactive,
      newSite: mayCreateSite(flags),
    };
    const result = await this.createProject(request);
    if (!result.created || result.answers === null) {
      process.exitCode = result.status;
      return;
    }
    // A demo's configuration was downloaded, so it is not trusted unseen; one without addresses needs no trust.
    if (!result.demo) await this.trustLocally(result.answers.target);
    process.exitCode = await this.connect(result, { ...flags, interactive }, server);
  }

  /** With the engine: it trusts the configuration create wrote, as its own `create` did. */
  private async trustLocally(folder: string): Promise<void> {
    const { localRuntime } = await import('../local-runtime.js');
    const note = await localRuntime()?.created(folder);
    if (note) this.logToStderr(note);
  }

  private async serverOf(typed: string | undefined): Promise<string | undefined> {
    if (typed === undefined) return undefined;
    const { ServerAddressError, serverOrigin } = await import('../remote/servers.js');
    try {
      return serverOrigin(typed);
    } catch (error) {
      if (error instanceof ServerAddressError) this.error(error.message, { exit: 2 });
      throw error;
    }
  }

  private async createProject(request: CreateRequest): Promise<CreateResult> {
    const { CreateUsageError, createProject, printResult } = await import('create-foliwake');
    const io = { cwd: process.cwd(), stdin: process.stdin, stdout: process.stdout, stderr: process.stderr };
    try {
      const result = await createProject(request, { ...io, env: process.env });
      printResult(result, io, COMMAND);
      return result;
    } catch (error) {
      if (error instanceof CreateUsageError) this.error(error.message, { exit: 2 });
      throw error;
    }
  }

  private async connect(result: CreateResult, flags: ConnectFlags, server: string | undefined): Promise<number> {
    const answers = result.answers!;
    const out =
      (stream: NodeJS.WriteStream) =>
      (text = '') =>
        void stream.write(`${text}\n`);
    const io = { out: out(process.stdout), err: out(process.stderr) };
    const { connectStep, laterConnectCommand } = await import('../create-connect.js');
    const { signInHere } = await import('../remote/sign-in-here.js');
    let known = server ?? null;
    const connected =
      flags.connect === false
        ? null
        : await connectStep(
            {
              target: answers.target,
              siteId: answers.siteId,
              committed: result.committed,
              interactive: flags.interactive,
              createSite: flags['create-site'],
              linkSite: flags['link-site'],
              server,
              relink: flags.relink,
              org: flags.org,
              prompts: STREAMS,
              signIn: (origin) => signInHere(origin, { insecureStorage: flags['insecure-storage'] }),
              onServer: (origin) => (known = origin),
            },
            io,
          );
    if (connected === null) {
      const { localSiteId } = await import('create-foliwake');
      // Somebody in a terminal who named nothing is asked again then, so the command needs to name nothing either.
      const isOpen = flags.interactive && known === null && flags['link-site'] === undefined && !answers.siteId;
      const site = isOpen ? null : (flags['link-site'] ?? localSiteId(answers.siteId, answers.target));
      const later = { cwd: process.cwd(), target: answers.target, site, server: known };
      io.out('To publish it, link the folder to a site on your Foliwake server (it signs in when needed):');
      io.out(`  ${laterConnectCommand({ ...later, link: flags['link-site'] !== undefined })}`);
    }
    return connected === null || connected === 0 ? result.status : connected;
  }
}

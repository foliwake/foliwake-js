// Base class of every command that maps to one core operation on a server. A command is a thin wrapper: it
// turns flags into the operation's input, calls it, writes text for people with `this.log` and returns the
// raw answer, which `--json` prints. Flags, texts and JSON are the engine CLI's own for the same command.
// With the engine's runtime registered (local-runtime.ts) the same command also runs on this computer.
import { Command, Errors, Flags } from '@oclif/core';
import type { PrettyPrintableError } from '@oclif/core/interfaces';
import type { CoreCaller, CoreOutput } from '@foliwake/core-contract';

import { type LocalCore, localRuntime } from './local-runtime.js';
import { debugStack, errorText, failureOf } from './command-error.js';
import { ENGINE, NEEDS_ENGINE, SERVER_FLAG, SITE_FLAG, localFlag } from './core-flags.js';
import { type CommandTarget, adviceWithTarget, withTarget } from './media/restore-command.js';
import type { CoreError } from './remote/core-failure.js';
import type { SiteFrom } from './project-folder.js';
import type { Target } from './remote/servers.js';
import { type Operation, waitInSlices } from './remote/wait-slices.js';
import { COMMAND } from './settings.js';
import { isAttended, questionStreams, terminalConfirm, yesFlag } from './terminal.js';

/** Commit or end: a long sync or publication finishes long before; the wait stops nothing. */
const COMMIT_WAIT_MS = 24 * 60 * 60 * 1000;
/** Default waits start from this settle delay (the server's own is not known here). */
const REMOTE_SETTLE_DELAY_MS = 30_000;

const NO_SERVER =
  `No Foliwake server is named: pass --server, link this folder (\`${COMMAND} site link <id>\`), ` +
  `set FOLIWAKE_SERVER, or sign in with \`${COMMAND} login\`.`;

const UNCHANGED = 'Nothing was changed.';

/** An action of the role table, as `sites.access` names them. */
export type SiteAction = Extract<keyof CoreOutput<'sites.access'>['actions'], string>;

/** The flags and arguments of a command line, as oclif parsed them. */
export interface CommandLine {
  flags: Record<string, unknown>;
  args: Record<string, unknown>;
}

/** The entry name of a command's trace: its words joined by dots (`code:deploy` → `code.deploy`). */
const commandSpanName = (id: string | undefined): string => (id ?? 'command').replaceAll(':', '.');

export abstract class CoreCommand extends Command {
  static enableJsonFlag = true;

  static baseFlags = {
    debug: Flags.boolean({ description: 'print the underlying error on stderr', helpGroup: 'GLOBAL' }),
    server: Flags.string({ description: SERVER_FLAG, helpGroup: 'GLOBAL' }),
  };

  /** A local project configuration: the engine's; alone, scripts written for the engine get a clear answer. */
  static configFlag = {
    config: localFlag(
      'config',
      'project configuration (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json in this folder)',
      'a local project configuration',
    ),
  };

  /** For commands that act on a site. Without `--site`: the folder's linked site, else the server's only one. */
  static siteFlags = {
    ...CoreCommand.configFlag,
    site: Flags.string({ description: SITE_FLAG }),
  };

  /** Reading this computer's working files instead of the site's sources: the engine's local runtime. */
  static contentFlag = {
    content: localFlag(
      'content',
      "this folder instead of the site's content sources; refused when they need the page ledger",
      "this folder instead of the site's content sources",
    ),
  };

  /** The whole input of the operation as JSON, for what flags cannot express. Its schema checks it. */
  static inputFlag = {
    input: Flags.string({ description: 'raw JSON for the full operation input; overrides the other input flags' }),
  };

  static refreshWaitFlag = {
    'wait-timeout': Flags.integer({
      min: 0,
      description:
        "limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s); " +
        'still pending then: exit 3, `operation recover` finishes it',
    }),
  };

  static expectLiveFlags = {
    expect: Flags.string({
      description: 'the live site release you saw (sr_…, as `site status` shows it); refused when live is another one',
      exclusive: ['latest-live'],
    }),
    'latest-live': Flags.boolean({
      description: 'expect the live release as it is now (read once, before the request)',
      exclusive: ['expect'],
    }),
  };

  /** For a command that asks before it acts: see `agreed`. */
  static yesFlag = yesFlag('do not ask; required without a terminal and with --json');

  static expectBranchFlags = {
    expect: Flags.string({
      helpValue: 'sel_…|none',
      description:
        'the selection of the branch you saw (`branch list --json` shows it; `none`: the branch had no preview); ' +
        'refused when it is another one',
      exclusive: ['latest-selection', 'sequence'],
    }),
    'latest-selection': Flags.boolean({
      description: "expect the branch's selection as it is now (read once, before the request)",
      exclusive: ['expect', 'sequence'],
    }),
    sequence: Flags.integer({
      min: 1,
      description:
        'deployment ordering (a positive integer such as the CI run id), instead of --expect: refused as ' +
        'superseded when a request with a higher sequence already updated or deleted this branch',
      exclusive: ['expect', 'latest-selection'],
    }),
  };

  /** Accepted as in the engine's CLI; only the total time is known here (phase timings need the engine). */
  static timingsFlag = {
    timings: Flags.boolean({
      description: ENGINE
        ? 'report phase timings, request counts and transferred bytes on stderr (one JSON line with --json); ' +
          'also FOLIWAKE_TIMINGS=1 or FOLIWAKE_TIMINGS_FILE=<file>'
        : 'report the total time on stderr (one JSON line with --json); also FOLIWAKE_TIMINGS=1 ' +
          '(phase timings need the engine)',
    }),
  };

  /**
   * The action of the role that the write of this command needs, as `sites.access` names it. The role is looked at
   * first, before anything else is asked about the site: so a caller who may not do it gets the same answer whatever
   * the command line names, and learns nothing from the reads that come before the write. Null: the command only
   * reads, or its first request is the write itself.
   */
  protected static readonly needs: SiteAction | null = null;

  /** True for a command whose work a local project folder allows (`page check`): see project-folder.ts. */
  protected static readonly worksOnProject: boolean = false;

  /** This run is for the project in this folder, not for a server: `core` and `target` are not set. */
  protected onProject = false;
  /** The site line is printed once, whatever asks for the site. */
  private saidSite = false;
  /** The command line as oclif parsed it in `init`. */
  private given: CommandLine = { flags: {}, args: {} };
  /** The site of a server that the command is about. */
  private asked: CommandTarget | null = null;

  protected core!: CoreCaller;
  /** The server this command's calls go to; unset when it runs locally (`local`). */
  protected target!: Target;
  /** The engine's core on this computer, when the command runs locally. */
  protected local: LocalCore | null = null;
  private coreError: CoreError | null = null;

  // With the engine, each command is the entry of its trace when traces are exported.
  protected async _run<T>(): Promise<T> {
    const engine = localRuntime();
    if (!engine) return super._run<T>();
    return engine.traced(commandSpanName(this.id), () => super._run<T>());
  }

  /** Commands with a direct HTTP mode need no site, settings or sign-in there. */
  protected needsCore(_flags: Record<string, unknown>): boolean {
    return true;
  }

  async init(): Promise<void> {
    await super.init();
    // `parse()` without its command cannot type the flags of the subclass.
    const { flags, args } = await this.parse();
    this.given = { flags, args };
    if (!this.needsCore(flags)) return;
    const text = (name: string) => (typeof flags[name] === 'string' ? (flags[name] as string) : undefined);
    const engine = localRuntime();
    if (!engine) {
      for (const name of ['config', 'content']) if (text(name)) this.error(`--${name} ${NEEDS_ENGINE}`, { exit: 2 });
    }
    const { chooseTarget } = await import('./local-target.js');
    const target = { server: text('server'), config: text('config'), content: text('content') };
    const choice = await this.guarded(() => chooseTarget(target));
    if (choice === 'local' && engine) {
      const content = text('content');
      const { default: path } = await import('node:path');
      const contentFolder = content === undefined ? undefined : path.resolve(process.cwd(), content);
      this.local = engine.open({ config: text('config'), content: contentFolder, debug: flags.debug === true });
      this.core = this.local.core;
      return;
    }
    if (text('content') !== undefined) {
      this.error('--content reads a folder on this computer; it does not apply to a server.', { exit: 2 });
    }
    const named = choice === 'local' ? null : choice;
    if (!engine && (await this.staysInProject(named))) return;
    this.target = await this.serverTarget(named);
    if (!this.forOneSite) await this.sayServer();
    const { SignInMovedError, remoteCallerFor } = await import('./remote/session.js');
    try {
      this.core = remoteCallerFor(this.target.origin);
    } catch (error) {
      if (error instanceof SignInMovedError) this.error(error.message, { exit: 1 });
      throw error;
    }
  }

  private get own(): typeof CoreCommand {
    return this.constructor as typeof CoreCommand;
  }

  /** Whether the command is for one site: it has the shared `--site` (an own flag of that name means another thing). */
  private get forOneSite(): boolean {
    return (this.own.flags as Record<string, unknown> | undefined)?.site === CoreCommand.siteFlags.site;
  }

  /** In an unlinked project folder: true when the command works on the project; one for a server's site is refused. */
  private async staysInProject(target: Target | null): Promise<boolean> {
    if (!this.forOneSite) return false;
    const { isLocalProject, notLinked } = await import('./project-folder.js');
    if (!isLocalProject(target)) return false;
    if (!this.own.worksOnProject) this.error(notLinked((this.id ?? '').replaceAll(':', ' '), target), { exit: 2 });
    this.onProject = true;
    return true;
  }

  /** On stderr, also with `--json`: see `announce`. */
  protected say(line: string): void {
    process.stderr.write(`${this.targeted(line)}\n`);
  }

  log(message?: string, ...args: unknown[]): void {
    super.log(message === undefined ? message : this.targeted(message), ...args);
  }

  logToStderr(message?: string, ...args: unknown[]): void {
    super.logToStderr(message === undefined ? message : this.targeted(message), ...args);
  }

  /** What is told of a site names it in the commands to run: the folder may be linked to another one. */
  private targeted(text: string): string {
    return this.asked === null ? text : withTarget(text, this.asked);
  }

  /** Before the first request: a command for one site says the server with the site, as soon as that is known. */
  private async sayServer(): Promise<void> {
    const { serverLine } = await import('./project-folder.js');
    this.say(serverLine(this.target));
  }

  private async saySite(site: string, from: SiteFrom): Promise<void> {
    if (this.local) return;
    this.asked = { origin: this.target.origin, site };
    if (this.saidSite) return;
    this.saidSite = true;
    const { siteLine } = await import('./project-folder.js');
    this.say(siteLine(site, from, this.target));
    await this.requireRole(site);
  }

  /** The action this run needs of the role; a command whose run may only read answers null for that run. */
  protected roleNeeded(_line: CommandLine): SiteAction | null {
    return this.own.needs;
  }

  /**
   * The one place where the role is looked at before the first read of a site. Refused as the server refuses the
   * write (ROLE_FORBIDS, exit 1). A server that does not tell the role decides at the write, as before.
   */
  private async requireRole(site: string): Promise<void> {
    const action = this.roleNeeded(this.given);
    if (action === null) return;
    const access = await this.core.sites.access({ site }).catch(() => null);
    if (access?.actions[action] !== false) return;
    const { roleForbids } = await import('./remote/core-failure.js');
    throw roleForbids(action);
  }

  /** Runs `choose`; a server address or flag combination it refuses exits 2 with its message. */
  private async guarded<T>(choose: () => T): Promise<T> {
    const { ServerAddressError } = await import('./remote/servers.js');
    try {
      return choose();
    } catch (error) {
      if (error instanceof ServerAddressError) this.error(error.message, { exit: 2 });
      throw error;
    }
  }

  private async serverTarget(target: Target | null): Promise<Target> {
    const { CLOUD_NOTE, CLOUD_ORIGIN, cloudConfigured } = await import('./remote/servers.js');
    if (target === null) this.error(NO_SERVER, { exit: 2 });
    if (target.origin === CLOUD_ORIGIN && !cloudConfigured()) this.error(CLOUD_NOTE, { exit: 1 });
    return target;
  }

  protected async resolveInput<TInput>(rawInput: string | undefined, fromFlags: () => TInput | Promise<TInput>) {
    if (rawInput == null) return fromFlags();
    const input = this.parsedInput(rawInput) as TInput;
    const { site } = (input ?? {}) as { site?: unknown };
    if (typeof site === 'string') await this.saySite(site, '--input');
    else if (!this.local) await this.sayServer();
    return input;
  }

  private parsedInput(rawInput: string): unknown {
    try {
      // The untyped boundary: the operation's own schema checks what the JSON holds.
      return JSON.parse(rawInput);
    } catch {
      this.error('--input is not valid JSON.', { exit: 2 });
    }
  }

  /** The site: `--site`, else the folder's linked site on this server, else the server's (or configuration's) only. */
  protected async siteInput(site: string | undefined): Promise<{ site: string }> {
    if (site == null && this.local) return this.onlyLocalSite(this.local);
    const linked = site == null ? await this.linkedSite() : null;
    const chosen = site ?? linked ?? (await this.onlySite());
    await this.saySite(chosen, site != null ? '--site' : linked !== null ? null : 'the only one there');
    return { site: chosen };
  }

  private async onlySite(): Promise<string> {
    await this.sayServer();
    const { sites } = await this.core.sites.list();
    const { origin } = this.target;
    if (sites.length !== 1) {
      this.error(`${sites.length} sites are available on ${origin}; choose one with --site.`, { exit: 2 });
    }
    return sites[0].id;
  }

  private async onlyLocalSite(local: LocalCore): Promise<{ site: string }> {
    const sites = await local.sites();
    if (sites.length !== 1) this.error(`${sites.length} sites are configured; choose one with --site.`, { exit: 2 });
    return { site: sites[0].id };
  }

  /** The site this folder is linked to on the server of this command; null: none there, or it runs locally. */
  protected async linkedSite(): Promise<string | null> {
    if (this.local) return null;
    const { readConnection } = await import('./remote/connection.js');
    const { nameOrigin } = await import('./remote/servers.js');
    const connection = readConnection(process.cwd());
    if (!connection || nameOrigin(connection.server) !== this.target.origin) return null;
    return connection.site;
  }

  /** The settle delay that default waits start from: the site's locally; a server's is not known, so a fixed one. */
  protected async settleDelayMs(siteId: string): Promise<number> {
    return this.local ? this.local.settleDelayMs(siteId) : REMOTE_SETTLE_DELAY_MS;
  }

  /** The `expect.live` of a write: `--expect`, or with `--latest-live` the live release read now. */
  protected async expectedLive(
    site: string,
    flags: { expect?: string | undefined; 'latest-live'?: boolean | undefined },
  ): Promise<string> {
    if (flags.expect !== undefined) return flags.expect;
    if (!flags['latest-live']) {
      this.error('Name the live release you expect: --expect <sr_…> (as `site status` shows it), or --latest-live.', {
        exit: 2,
      });
    }
    const { live } = await this.core.sites.status({ site });
    if (!live) this.error('This site has no live release yet.');
    return live.site_release;
  }

  /** The `expect` of a branch write: `--sequence`, `--expect`, or with `--latest-selection` the selection now. */
  protected async expectedBranch(
    site: string,
    branch: string,
    flags: { expect?: string | undefined; 'latest-selection'?: boolean | undefined; sequence?: number | undefined },
  ): Promise<{ sequence: number } | { selection: string | null }> {
    if (flags.sequence !== undefined) return { sequence: flags.sequence };
    if (flags.expect !== undefined) return { selection: flags.expect === 'none' ? null : flags.expect };
    if (!flags['latest-selection']) {
      this.error(
        'Name the branch selection you expect: --expect <sel_…|none> (as `branch list --json` shows it), ' +
          '--latest-selection, or --sequence <n> for a deployment.',
        { exit: 2 },
      );
    }
    const rows = await this.core.branches.list({ site });
    const row = rows.find((candidate) => candidate.branch === branch);
    return { selection: row && row.retired === null ? row.selection : null };
  }

  /** Follows an accepted operation to its commit (or end) and, with `--wait`, its cache refresh. */
  protected async follow(
    operation: Operation,
    { wait, waitTimeout }: { wait: boolean; waitTimeout: number | undefined },
  ): Promise<Operation> {
    const { site, id } = operation;
    const committed = await this.waitOperation({ site, id, until: 'commit', timeoutMs: COMMIT_WAIT_MS });
    if (!wait || committed.delivery?.state !== 'pending') return committed;
    const timeoutMs = waitTimeout === undefined ? (await this.settleDelayMs(site)) + 30_000 : waitTimeout * 1000;
    const seconds = Math.ceil(timeoutMs / 1000);
    if (!this.jsonEnabled()) this.log(`Cache refresh pending; waiting up to ${seconds} s for it…`);
    const delivered = await this.waitOperation({ site, id, until: 'delivery', timeoutMs });
    if (delivered.delivery?.state !== 'pending' || delivered.delivery.reason !== undefined) return delivered;
    // The time is up: locally, stop waiting here, so the row says why it is still pending.
    await this.local?.close();
    return this.core.operations.get({ site, id });
  }

  /** `operations.wait`: locally in one call; against a server in slices under its request timeout. */
  private waitOperation(input: { site: string; id: string; until: 'commit' | 'delivery'; timeoutMs: number }) {
    if (this.local) return this.core.operations.wait(input);
    return waitInSlices((sliceMs) => this.core.operations.wait({ ...input, timeoutMs: sliceMs }), input);
  }

  /** Runs `fn`; with `--timings` (or FOLIWAKE_TIMINGS=1) reports its time on stderr (phases: the engine's). */
  protected async timed<T>(name: string, requested: boolean, fn: () => Promise<T>): Promise<T> {
    const engine = localRuntime();
    if (engine) return engine.timed(name, { requested, json: this.jsonEnabled() }, fn);
    if (!requested && process.env.FOLIWAKE_TIMINGS !== '1') return fn();
    const started = performance.now();
    try {
      return await fn();
    } finally {
      this.reportTotal(name, Math.round(performance.now() - started));
    }
  }

  private reportTotal(name: string, totalMs: number): void {
    const line = this.jsonEnabled()
      ? JSON.stringify({ timings: { command: name, totalMs } })
      : `timings: ${name} ${totalMs} ms in total (phase timings need the engine)`;
    process.stderr.write(`${line}\n`);
  }

  // Locally: takes no new work and waits for what runs; a cache refresh still waiting is left to `operation recover`.
  async finally(error: Error | undefined): Promise<unknown> {
    await this.local?.close();
    return super.finally(error);
  }

  /** Whether a person can be asked here. `--json` is for programs: what it prints is the answer, never a question. */
  protected get canAsk(): boolean {
    return !this.jsonEnabled() && isAttended();
  }

  /**
   * The one rule for what takes something off live or away for good: `--yes`, or a person's yes in a terminal. Where
   * nobody can be asked it is refused, exit 2; no other flag stands for the yes, `--json` least of all. `unchanged`:
   * what is true without the yes.
   */
  protected async agreed(yes: boolean, question: string, unchanged = UNCHANGED): Promise<boolean> {
    if (yes) return true;
    const confirm = terminalConfirm({ json: this.jsonEnabled() });
    if (!confirm) this.refuseUnasked(`Nobody can be asked here (no terminal, or --json): add --yes. ${unchanged}`);
    if (await confirm(question)) return true;
    this.log(unchanged);
    return false;
  }

  /** The site id typed in a terminal, for what deletes a site or its storage; where nobody can be asked, `refusal`. */
  protected async typedSiteId(message: string, site: string, refusal: string): Promise<string> {
    if (!this.canAsk) this.refuseUnasked(refusal);
    const { isCancel, text } = await import('@clack/prompts');
    const answer = await text({ ...questionStreams(), message, placeholder: site });
    if (isCancel(answer)) this.error('Cancelled; nothing was changed.', { exit: 1 });
    return String(answer).trim();
  }

  protected refuseUnasked(message: string): never {
    this.error(message, { exit: 2 });
  }

  /**
   * The one rule of exit codes, for every command on core. A refusal exits 1: the command line was complete, and the
   * answer is no. Exit 2 is for a command line that lacks something (a flag, a value, a yes), and the call says so
   * (`exit: 2`). `catch` gives the same code with --json.
   */
  error(input: Error | string, options: { code?: string; exit: false } & PrettyPrintableError): void;
  error(input: Error | string, options?: { code?: string; exit?: number } & PrettyPrintableError): never;
  error(input: Error | string, options: { code?: string; exit?: number | false } & PrettyPrintableError = {}): void {
    if (options.exit === false) return super.error(input, { ...options, exit: false });
    return super.error(input, { ...options, exit: options.exit ?? 1 });
  }

  protected noteProvisional(provisional: boolean): void {
    if (!provisional || this.jsonEnabled()) return;
    this.logToStderr(
      'Note: page IDs of new pages are provisional here (the published pages were not consulted); ' +
        'preview/publish decide them.',
    );
  }

  protected toSuccessJson(result: unknown): unknown {
    return this.asked === null ? result : adviceWithTarget(result, this.asked);
  }

  protected toErrorJson(error: unknown): unknown {
    return { error: this.coreError ?? { message: error instanceof Error ? error.message : String(error) } };
  }

  // Anything that is not oclif's own goes through core's error shape and exits 1. Parse errors keep exit 2.
  protected async catch(error: Error & { exitCode?: number }): Promise<unknown> {
    if (error instanceof Errors.CLIError) {
      // With --json oclif prints the error and leaves the exit code at 1, whatever the error says.
      if (typeof error.oclif.exit === 'number') process.exitCode ??= error.oclif.exit;
      return super.catch(error);
    }
    const failure = await failureOf(error);
    this.coreError = failure.coreError;
    const origin = this.local ? undefined : this.target?.origin;
    if (process.argv.includes('--debug')) this.logToStderr(String(debugStack(failure)));
    return super.catch(new Errors.CLIError(errorText(failure.coreError, origin), { exit: 1 }));
  }
}

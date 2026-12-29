// `foliwake source remove <id>`: take a disabled source out of a site for good (core sources.removePlan and
// sources.remove). The steps are in ../../source-removal/removal.ts, the rules on the server.
import { Args, Errors, Flags } from '@oclif/core';

import { CoreCommand } from '../../core-command.js';
import type { RemovePlan } from '../../core-types.js';
import { harmless } from '../../lib/plain-text.js';
import { shellWord } from '../../lib/shell-word.js';
import { targetFlagsOf } from '../../media/restore-command.js';
import { harmlessFailure } from '../../remote/core-failure.js';
import type { Consent, RemovalOutcome, RemovalReport, SourceRemoval } from '../../source-removal/removal.js';

/** Done, or nothing left to do now; every other end is exit 1. */
const FINE: ReadonlySet<RemovalOutcome | null> = new Set<RemovalOutcome>(['planned', 'waiting', 'done']);

export default class SourceRemove extends CoreCommand {
  static description =
    'Take a disabled source with a remote upstream out of a site for good: it leaves the settings and the preview, ' +
    'and the server frees its files about a week later. It cannot be undone. Shows the plan first and asks for the ' +
    "source's id, makes a preview of every page and lets the server compare it; it never publishes. Run it again " +
    'after an interruption: it goes on. Exits 1 when it is blocked, failed or not finished (core sources.removePlan, ' +
    'sources.remove)';

  static examples = [
    '<%= config.bin %> source remove old-docs --dry-run',
    '<%= config.bin %> source remove old-docs',
    '<%= config.bin %> source remove old-docs --site my-site --confirm old-docs --json',
  ];

  static args = {
    source: Args.string({ description: 'the content source to remove (see `source list`)', required: true }),
  };

  static flags = {
    ...CoreCommand.siteFlags,
    confirm: Flags.string({
      description:
        'the source id, typed again: agrees to the plan without a question (needed without a terminal). It counts ' +
        'once: after lost removals were written back, or when the plan changed, the command stops',
    }),
    'dry-run': Flags.boolean({ description: 'print the plan (what goes, what stays, what blocks it), change nothing' }),
  };

  private removal: SourceRemoval | null = null;
  /** --confirm, until it was used. */
  private isConfirmed = false;
  /** --config as it was given, for the command line that goes on. */
  private configFlag: string | null = null;

  async run(): Promise<RemovalReport> {
    const { args, flags } = await this.parse(SourceRemove);
    const { source } = args;
    if (flags.confirm !== undefined && flags.confirm !== source) {
      this.error(`--confirm names another source than ${harmless(source)}. Nothing was changed.`, { exit: 2 });
    }
    this.isConfirmed = flags.confirm !== undefined;
    if (flags.config !== undefined) this.configFlag = `--config ${shellWord(flags.config)}`;
    const { site } = await this.siteInput(flags.site);
    this.removal = await this.removalOf(site, source);
    const report = flags['dry-run'] ? await this.removal.plan() : await this.agreedRun(this.removal);
    await this.sayEnd(report);
    if (!FINE.has(report.outcome)) process.exitCode = 1;
    return report;
  }

  private async removalOf(site: string, source: string): Promise<SourceRemoval> {
    const { SourceRemoval } = await import('../../source-removal/removal.js');
    const { planLines, stepLines } = await import('../../render/source-removal.js');
    return new SourceRemoval({
      core: this.core,
      site,
      source,
      agree: (plan) => this.agree(plan),
      follow: (operation) => this.follow(operation, { wait: false, waitTimeout: undefined }),
      show: (plan) => this.logLines(['', ...planLines(plan)]),
      told: (step, plan) => this.logLines(stepLines(step, plan)),
      say: (line) => this.say(line),
    });
  }

  private async agreedRun(removal: SourceRemoval): Promise<RemovalReport> {
    const { NotAgreed } = await import('../../source-removal/removal.js');
    const { notAgreed } = await import('../../render/source-removal.js');
    try {
      return await removal.run();
    } catch (error) {
      const { plan, source } = removal.report;
      if (error instanceof NotAgreed) this.error(notAgreed(plan, shellWord(harmless(source))), { exit: 2 });
      throw error;
    }
  }

  /** --confirm agrees to the first plan alone; after that, and without it, a person in a terminal is asked. */
  private async agree(plan: RemovePlan): Promise<Consent> {
    if (this.isConfirmed) {
      this.isConfirmed = false;
      return 'yes';
    }
    if (this.jsonEnabled() || !process.stdin.isTTY || !process.stdout.isTTY) return 'nobody';
    return (await this.askTyped(plan)) ? 'yes' : 'no';
  }

  /** The source id, or before a repair another word: a wrong key or an answer to the other question agrees to neither. */
  private async askTyped(plan: RemovePlan): Promise<boolean> {
    const { isRepair } = await import('../../source-removal/removal.js');
    const { REPAIR_WORD, removalQuestion, repairQuestion } = await import('../../render/source-removal.js');
    const { typedAnswer } = await import('../../source-removal/typed-answer.js');
    const word = isRepair(plan) ? REPAIR_WORD : plan.source;
    return (await typedAnswer(isRepair(plan) ? repairQuestion(plan) : removalQuestion(plan), word)) === word;
  }

  private async sayEnd(report: RemovalReport): Promise<void> {
    const { commandOf, endLines } = await import('../../render/source-removal.js');
    this.logLines(endLines(report, commandOf(shellWord(report.source), this.targetFlags(report.site))));
  }

  private targetFlags(site: string): string {
    if (this.local)
      return this.configFlag === null ? `--site ${shellWord(site)}` : `--site ${shellWord(site)} ${this.configFlag}`;
    return targetFlagsOf({ origin: this.target.origin, site });
  }

  private logLines(lines: readonly string[]): void {
    for (const line of lines) this.log(line);
  }

  // The server's texts are on every line; none of them may steer the terminal.
  log(message?: string, ...args: unknown[]): void {
    super.log(message === undefined ? message : harmless(message), ...args);
  }

  logToStderr(message?: string, ...args: unknown[]): void {
    super.logToStderr(message === undefined ? message : harmless(message), ...args);
  }

  protected say(line: string): void {
    super.say(harmless(line));
  }

  /** With what was done before the failure: the next run goes on from there. */
  protected toErrorJson(error: unknown): unknown {
    const { report } = this.removal ?? {};
    const isStarted = report !== undefined && report.plan !== null;
    return { ...(super.toErrorJson(error) as object), ...(isStarted ? report : {}) };
  }

  protected async catch(error: Error & { exitCode?: number }): Promise<unknown> {
    // oclif exits 1 with --json, whatever the error says.
    if (error instanceof Errors.CLIError) process.exitCode ??= error.oclif.exit;
    return super.catch(harmlessFailure(error));
  }
}

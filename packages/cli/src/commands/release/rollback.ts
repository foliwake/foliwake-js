// `foliwake release rollback`: make an earlier site release live again (core channels.rollback).
// With a release (`sr_…`): that one, expecting the live release named by --expect or --latest-live, once --yes or a
// person in a terminal agrees.
// Without one: one step back (../../rollback-decision.ts): the plan is shown, then asked in a terminal; --yes acts
// without asking, and --json without --yes prints the plan and changes nothing.
import { Args } from '@oclif/core';

import type { RollbackPlan } from '../../core-types.js';
import { type CommandLine, CoreCommand, type SiteAction } from '../../core-command.js';
import { longWriteReport } from '../../render/operation-result.js';
import { type RollbackInput, StepBackNeedsYes, decideStepBack } from '../../rollback-decision.js';
import { allFlag, writeRedirectJson } from '../../redirects/display.js';
import { rollbackPlanLines } from '../../render/rollback-plan.js';
import { rollbackComparison, StepBackRefused } from '../../rollback-step.js';
import { terminalConfirm, yesFlag } from '../../terminal.js';

const UNCHANGED = 'Nothing was changed.';

export default class ReleaseRollback extends CoreCommand {
  protected static readonly needs = 'release.rollback' as const;

  static description =
    'Restore earlier code, pages and redirects in a new live release. Without a release ID, go ' +
    'one step back (undo the latest change to live: the release live before it), after showing what changes and ' +
    'asking. With a release it asks too. Refused when live is not the release you expected (core channels.rollback)';

  static examples = [
    '<%= config.bin %> release rollback   # one step back: shows the plan, then asks',
    '<%= config.bin %> release rollback --yes   # one step back without asking (scripts)',
    '<%= config.bin %> release rollback --json   # the plan as JSON; nothing changes',
    '<%= config.bin %> release rollback sr_… --expect sr_…',
    '<%= config.bin %> release rollback sr_… --latest-live --yes --json   # scripts',
  ];

  static args = {
    to: Args.string({ description: 'the site release to go back to (sr_…); default: one step back' }),
  };

  static flags = {
    ...CoreCommand.siteFlags,
    all: allFlag,
    ...CoreCommand.expectLiveFlags,
    ...CoreCommand.refreshWaitFlag,
    ...CoreCommand.inputFlag,
    ...yesFlag(
      'do not ask; required without a terminal and with --json (one step back with --json and without it: the plan)',
    ),
  };

  private redirects?: RollbackPlan['redirects'];

  /** One step back shows its plan to every reader, and looks at the role itself before it asks. */
  protected roleNeeded(line: CommandLine): SiteAction | null {
    const stepsBack = line.args.to == null && line.flags.input == null;
    return stepsBack ? null : super.roleNeeded(line);
  }

  protected logJson = writeRedirectJson;

  protected toErrorJson(error: unknown) {
    const answer = super.toErrorJson(error);
    return this.redirects ? { ...(answer as object), redirects: this.redirects } : answer;
  }

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(ReleaseRollback);
    if (flags.input == null && args.to == null) return this.stepBack(flags);
    const input = await this.resolveInput(flags.input, async () => {
      const { site } = await this.siteInput(flags.site);
      return { site, to: args.to as string, expect: { live: await this.expectedLive(site, flags) } };
    });
    if (flags.input != null) this.checkInput(input);
    const plan = await rollbackComparison(this.core, { site: input.site, to: input.to });
    if (!plan) this.say('This server cannot compare releases. Rollback restores the whole release.');
    if (plan) this.requireSameReleases(plan, input);
    if (plan?.redirects?.changes) this.redirects = plan.redirects;
    if (plan && this.redirects && !this.jsonEnabled()) {
      for (const line of rollbackPlanLines(plan, flags.all)) this.log(line);
    }
    if (!(await this.agreed(flags.yes, `Make ${input.to} live again, including code, pages and redirects?`)))
      return null;
    return this.rollBack(input, flags['wait-timeout']);
  }

  /** The comparison needs these fields before the server can validate the full rollback request. */
  private checkInput(input: RollbackInput): void {
    const fields = [input?.site, input?.to, input?.expect?.live];
    if (fields.some((value) => typeof value !== 'string' || !value.trim())) {
      this.error('--input requires site, to and expect.live as non-empty strings.', { exit: 2 });
    }
  }

  /** A refusal (exit 1, also with --json): the comparison is not of the live release the caller expects. */
  private requireSameReleases(plan: RollbackPlan, input: RollbackInput): void {
    if (plan.live !== input.expect.live) {
      this.error(`Live is ${plan.live}, not the release you expected (${input.expect.live}). ${UNCHANGED}`);
    }
    if (plan.to !== input.to) this.error(`The server compared another release than ${input.to}. ${UNCHANGED}`);
  }

  /** The rollback itself, followed to its commit and its cache refresh. */
  private async rollBack(input: RollbackInput, waitTimeout: number | undefined): Promise<unknown> {
    const operation = await this.follow(await this.core.channels.rollback(input), { wait: true, waitTimeout });
    const report = longWriteReport(operation, `Rolled back to ${input.to}`);
    if (!this.jsonEnabled()) for (const line of report.lines) this.log(line);
    process.exitCode = report.exitCode;
    return this.redirects ? { ...operation, redirects: this.redirects } : operation;
  }

  /** One step back: the decision (shown, asked) of rollback-decision.ts; rolls back only on `act`. */
  private async stepBack(flags: {
    site?: string;
    expect?: string;
    yes: boolean;
    all: boolean;
    'wait-timeout'?: number;
  }) {
    const { site } = await this.siteInput(flags.site);
    const decision = await this.refusedAsError(() =>
      decideStepBack(this.core, site, {
        expected: flags.expect,
        yes: flags.yes,
        all: flags.all,
        json: this.jsonEnabled(),
        confirm: terminalConfirm(),
        log: (line) => this.log(line),
      }),
    );
    if (decision.kind === 'act') {
      this.redirects = decision.redirects;
      return this.rollBack(decision.input, flags['wait-timeout']);
    }
    if (decision.kind === 'declined') this.log(UNCHANGED);
    return decision.plan;
  }

  /** A refusal of the step back exits 1 with its sentence; no terminal and no --yes exits 2. */
  private async refusedAsError<T>(decide: () => Promise<T>): Promise<T> {
    try {
      return await decide();
    } catch (error) {
      if (error instanceof StepBackRefused) this.error(error.message, { exit: exitOf(error) });
      throw error;
    }
  }
}

const exitOf = (error: StepBackRefused): number => (error instanceof StepBackNeedsYes ? 2 : 1);

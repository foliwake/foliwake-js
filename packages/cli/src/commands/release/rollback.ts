// `foliwake release rollback`: make an earlier site release live again (core channels.rollback).
// With a release (`sr_…`): that one, expecting the live release named by --expect or --latest-live, once --yes or a
// person in a terminal agrees.
// Without one: one step back (../../rollback-decision.ts): the plan is shown, then asked in a terminal; --yes acts
// without asking, and --json without --yes prints the plan and changes nothing.
import { Args, Flags } from '@oclif/core';

import { CoreCommand } from '../../core-command.js';
import { terminalConfirm } from '../../project-publish.js';
import { longWriteReport } from '../../render/operation-result.js';
import { type RollbackInput, StepBackNeedsYes, decideStepBack } from '../../rollback-decision.js';
import { StepBackRefused } from '../../rollback-step.js';

export default class ReleaseRollback extends CoreCommand {
  static description =
    'Make an earlier site release live again, code and pages as they were, as a new release. Without a release: ' +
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
    ...CoreCommand.expectLiveFlags,
    ...CoreCommand.refreshWaitFlag,
    ...CoreCommand.inputFlag,
    yes: Flags.boolean({
      description:
        'do not ask; required without a terminal and with --json (one step back with --json and without it: the plan)',
    }),
  };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(ReleaseRollback);
    if (flags.input == null && args.to == null) return this.stepBack(flags);
    const input = await this.resolveInput(flags.input, async () => {
      const { site } = await this.siteInput(flags.site);
      return { site, to: args.to as string, expect: { live: await this.expectedLive(site, flags) } };
    });
    if (!(await this.agreed(flags.yes, `Make ${input.to} live again, code and pages?`))) return null;
    return this.rollBack(input, flags['wait-timeout']);
  }

  /** The rollback itself, followed to its commit and its cache refresh. */
  private async rollBack(input: RollbackInput, waitTimeout: number | undefined): Promise<unknown> {
    const operation = await this.follow(await this.core.channels.rollback(input), { wait: true, waitTimeout });
    const report = longWriteReport(operation, `Rolled back to ${input.to}`);
    if (!this.jsonEnabled()) for (const line of report.lines) this.log(line);
    process.exitCode = report.exitCode;
    return operation;
  }

  /** One step back: the decision (shown, asked) of rollback-decision.ts; rolls back only on `act`. */
  private async stepBack(flags: { site?: string; expect?: string; yes: boolean; 'wait-timeout'?: number }) {
    const { site } = await this.siteInput(flags.site);
    const decision = await this.refusedAsError(() =>
      decideStepBack(this.core, site, {
        expected: flags.expect,
        yes: flags.yes,
        json: this.jsonEnabled(),
        confirm: terminalConfirm(process.stdin, process.stdout),
        log: (line) => this.log(line),
      }),
    );
    if (decision.kind === 'act') return this.rollBack(decision.input, flags['wait-timeout']);
    if (decision.kind === 'declined') this.log('Nothing was changed.');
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

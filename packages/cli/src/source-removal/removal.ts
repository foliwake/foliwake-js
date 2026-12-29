// The removal of a source, as far as it can go now: the server says what comes next (`next` of its plan), and this does
// it, one step after the other. What a person agreed to is one plan, and that plan's `expect` is what is sent.
//
//   repair   lost removals are written back. Agreed to on its own: it is never a yes to the removal itself
//   remove   the source leaves the site. Agreed to with the plan that is sent
//   preview  of every page, waited for
//   compare  the server compares that preview; its cleanup may then take the files
//
// Nothing is remembered here: a run that was stopped is started again, asks for the plan and goes on from there.
import type { CoreCaller, Operation, RemovePlan } from '../core-types.js';
import { harmlessAnswer } from '../lib/plain-text.js';
import type { Problem } from '../lib/problems.js';
import { type CoreError, CoreFailure } from '../remote/core-failure.js';
import { operationProblemLines, operationProblems } from '../render/operation-problems.js';
import { isUndecided } from '../step-answer.js';
import { operationsIn, planIn, previewIn, releaseOf } from './answers.js';
import { isOwnChange } from './own-change.js';

export type RemovalStep = 'repair' | 'remove' | 'preview' | 'compare';

/**
 * How a run ended. `planned`: `--dry-run`; `waiting`: all is done but for the cleanup of the server; `done`: nothing is
 * left. The others did not finish: `blocked`: the plan says why; `declined`: a person said no; `repaired`, `changed`:
 * lost removals were written back, or the plan became another one, and nobody was there to ask again; `differs`: the
 * new preview is not as it should be; `incomplete`: the server has the same step left after it.
 */
export type RemovalOutcome =
  'planned' | 'blocked' | 'declined' | 'repaired' | 'changed' | 'differs' | 'incomplete' | 'waiting' | 'done';

/** What `--json` prints. */
export interface RemovalReport {
  site: string;
  source: string;
  outcome: RemovalOutcome | null;
  /** What this run did. */
  steps: RemovalStep[];
  /** The preview this run made: `foliwake operation get` tells more of it. */
  preview: { operation: string; problems: Problem[] } | null;
  /** The plan as the server told it last; null: it told none. */
  plan: RemovePlan | null;
}

export type Consent = 'yes' | 'no' | 'nobody';

export interface RemovalWork {
  core: CoreCaller;
  site: string;
  source: string;
  /** Asks a person about this plan; `nobody`: there is nobody to ask. */
  agree: (plan: RemovePlan) => Promise<Consent>;
  /** Waits until the operation is over. */
  follow: (operation: Operation) => Promise<Operation>;
  /** Shows a whole plan. */
  show: (plan: RemovePlan) => void;
  /** Tells what a step came to; `plan`: the one after it. */
  told: (step: RemovalStep, plan: RemovePlan) => void;
  say: (line: string) => void;
}

/** There was nobody to ask, and nothing was written. */
export class NotAgreed extends Error {}

/** The plan that was agreed to is not the one of now. */
const CHANGED: ReadonlySet<string> = new Set(['SOURCE_REMOVE_CHANGED', 'CONFIG_CONFLICT']);
const UNFINISHED: ReadonlySet<string> = new Set(['queued', 'running']);

const LOST = 'No answer came from the server. Asking it what was done; nothing is sent again before that.';

export const isRepair = ({ expect }: RemovePlan): boolean => expect.repair.length > 0;

/** The error of core, of a server or of the engine on this computer, whose failure is a class of its own. */
const coreErrorOf = (error: unknown): Partial<CoreError> =>
  (error as { coreError?: Partial<CoreError> } | null)?.coreError ?? {};

const codeOf = (error: unknown): string => coreErrorOf(error).code ?? '';

/** Whether the same step is still to be done: a request without an answer changed nothing that shows. */
const isSameStep = (a: RemovePlan, b: RemovePlan): boolean => stepKey(a) === stepKey(b);

const stepKey = ({ next, retired, inSettings, expect }: RemovePlan): string =>
  JSON.stringify([next, retired !== undefined, inSettings, expect.repair]);

function endOf({ next }: RemovePlan): RemovalOutcome | null {
  if (next === 'blocked') return 'blocked';
  if (next === 'wait') return 'waiting';
  return next === 'done' ? 'done' : null;
}

export class SourceRemoval {
  readonly report: RemovalReport;
  /**
   * The yes to the removal of the source, for the steps after it too: as long as nothing but these steps changed the
   * plan. A yes to a repair does not count.
   */
  private agreed = false;
  /** Why it has to be asked again. */
  private again: 'repaired' | 'changed' = 'changed';
  private shown: RemovePlan | null = null;
  /** A step was sent; whether it changed anything is another question. */
  private sent = false;
  /** The answer that would tell which revision this run gave the settings was lost. */
  private isUnsure = false;
  private previewed = false;
  private waited = false;

  constructor(private readonly work: RemovalWork) {
    const { site, source } = work;
    this.report = { site, source, outcome: null, steps: [], preview: null, plan: null };
  }

  /** Shows the plan and writes nothing. */
  async plan(): Promise<RemovalReport> {
    const plan = await this.askPlan();
    this.show(plan);
    return this.ended(endOf(plan) ?? 'planned');
  }

  /** Shows the plan, asks, and goes as far as it can. */
  async run(): Promise<RemovalReport> {
    this.show(await this.askPlan());
    for (;;) {
      const plan = this.report.plan!;
      const outcome = endOf(plan) ?? (await this.refused(plan)) ?? (await this.step(plan));
      if (outcome === 'blocked') this.show(plan);
      if (outcome !== null) return this.ended(outcome);
    }
  }

  private ended(outcome: RemovalOutcome): RemovalReport {
    this.report.outcome = outcome;
    return this.report;
  }

  private async askPlan(): Promise<RemovePlan> {
    const { core, site, source } = this.work;
    const plan = planIn(await core.sources.removePlan({ site, source }), { site, source });
    this.report.plan = plan;
    return plan;
  }

  private show(plan: RemovePlan): void {
    if (this.shown === plan) return;
    this.shown = plan;
    this.work.show(plan);
  }

  /** Asks about a plan that nobody agreed to yet, after it is shown. Null: go on. */
  private async refused(plan: RemovePlan): Promise<RemovalOutcome | null> {
    if (this.agreed) return null;
    this.show(plan);
    const consent = await this.work.agree(plan);
    if (consent === 'no') return 'declined';
    if (consent === 'nobody' && !this.sent) throw new NotAgreed();
    if (consent === 'nobody') return this.again;
    this.agreed = !isRepair(plan);
    this.isUnsure = false;
    this.previewed = false;
    this.waited = false;
    return null;
  }

  /** Null: go on with the plan as it is now. */
  private step(plan: RemovePlan): Promise<RemovalOutcome | null> {
    this.sent = true;
    return plan.next === 'preview' ? this.previewStep(plan) : this.removeStep(plan);
  }

  private async removeStep(before: RemovePlan): Promise<RemovalOutcome | null> {
    const { core, site, source } = this.work;
    try {
      this.report.plan = planIn(await core.sources.remove({ site, source, expect: before.expect }), { site, source });
    } catch (error) {
      if (CHANGED.has(codeOf(error))) return this.planChanged(coreErrorOf(error));
      if (!isUndecided(codeOf(error))) throw error;
      await this.askWhatWasDone(before, error);
    }
    return isRepair(before) ? this.afterRepair(before) : this.afterRemove(before);
  }

  /** The source itself is asked about anew, whatever was agreed to before. */
  private afterRepair({ expect }: RemovePlan): null {
    const after = this.report.plan!;
    const isWrittenBack = !expect.repair.some((source) => after.expect.repair.includes(source));
    if (isWrittenBack) this.did('repair');
    this.askAgain(isWrittenBack ? 'repaired' : 'changed');
    return null;
  }

  private afterRemove(before: RemovePlan): RemovalOutcome | null {
    const after = this.report.plan!;
    if (isRepair(after) || after.retired === undefined) {
      this.askAgain('changed');
      return null;
    }
    this.did(before.retired === undefined ? 'remove' : 'compare');
    if (after.next === 'remove') return 'incomplete';
    if (this.isUnsure) this.askAgain('changed');
    else this.keepYes(before, before.expect.preview);
    return null;
  }

  private did(step: RemovalStep): void {
    this.report.steps.push(step);
    this.work.told(step, this.report.plan!);
  }

  private askAgain(why: 'repaired' | 'changed'): void {
    this.agreed = false;
    this.again = why;
  }

  /** The yes goes on when only the step that was sent changed the plan; `preview`: the release it should have. */
  private keepYes(before: RemovePlan, preview: string | null): void {
    if (!isOwnChange(before, this.report.plan!, preview)) this.askAgain('changed');
  }

  /** Who took the source out, when it is out by now, is in the plan that is shown. */
  private async planChanged({ code, message }: Partial<CoreError>): Promise<null> {
    this.work.say(`${code}: ${message}`);
    await this.askPlan();
    this.askAgain('changed');
    return null;
  }

  /** After a request without an answer: the plan of now says whether it was done. Thrown when it does not show. */
  private async askWhatWasDone(before: RemovePlan, error: unknown): Promise<void> {
    this.work.say(LOST);
    if (isSameStep(before, await this.askPlan())) throw error;
    this.isUnsure = before.inSettings;
  }

  private async previewStep(before: RemovePlan): Promise<RemovalOutcome | null> {
    if (this.previewed) return 'differs';
    const running = this.waited ? null : await this.unfinishedPreview();
    if (running === null) return this.ownPreview(before);
    // Perhaps of a run that was stopped. Whether it will do is seen in the plan after it.
    this.waited = true;
    const made = await this.waitFor(running);
    if (made.state !== 'succeeded') throw new PreviewFailed(made);
    const after = await this.askPlan();
    // It may be somebody else's: comparing it is agreed to, replacing a newer one is not.
    this.keepYes(before, after.next === 'preview' ? before.expect.preview : releaseOf(made));
    return null;
  }

  private async unfinishedPreview(): Promise<Operation | null> {
    const { core, site } = this.work;
    const operations = operationsIn(await core.operations.list({ site }), site);
    return operations.find(({ kind, state }) => kind === 'preview' && UNFINISHED.has(state)) ?? null;
  }

  private async waitFor(operation: Operation): Promise<Operation> {
    const { follow, say, site } = this.work;
    say(`A preview of this site is being made (${operation.id}); waiting for it…`);
    return previewIn(await follow(operation), site, operation.id);
  }

  private async ownPreview(before: RemovePlan): Promise<null> {
    this.previewed = true;
    const made = await this.makePreview(before);
    if (made !== null) this.keepPreview(made);
    await this.askPlan();
    if (made !== null) this.did('preview');
    if (made === null) this.askAgain('changed');
    else this.keepYes(before, releaseOf(made) ?? before.expect.preview);
    return null;
  }

  /** Null: its answer was lost, and the plan does not ask for a preview any more. */
  private async makePreview({ expect }: RemovePlan): Promise<Operation | null> {
    const { core, site, say, follow } = this.work;
    say('Making a preview of every page…');
    try {
      const input = { site, pages: null, expect: { preview: expect.preview } };
      const accepted = previewIn(await core.channels.preview(input), site);
      return previewIn(await follow(accepted), site, accepted.id);
    } catch (error) {
      if (!isUndecided(codeOf(error))) throw error;
      return this.findPreview(error);
    }
  }

  /** After a request without an answer: the preview may still be made, or be there already. */
  private async findPreview(error: unknown): Promise<Operation | null> {
    this.work.say(LOST);
    const running = await this.unfinishedPreview();
    if (running !== null) return this.waitFor(running);
    if ((await this.askPlan()).next === 'preview') throw error;
    return null;
  }

  private keepPreview(operation: Operation): void {
    const problems = harmlessAnswer(operationProblems(operation));
    this.report.preview = { operation: operation.id, problems };
    for (const line of operationProblemLines(operation)) this.work.say(line);
    if (operation.state !== 'succeeded') throw new PreviewFailed(operation);
  }
}

/** The preview ended without success: its own reason. */
export class PreviewFailed extends CoreFailure {
  constructor({ id, state, error }: Operation) {
    const message = error?.message ?? 'The server does not say why.';
    const reason = error ?? { code: 'PREVIEW_FAILED', category: 'internal' as const, retryable: false };
    super({ ...reason, message: `The preview did not succeed (${state}, operation ${id}). ${message}` });
  }
}

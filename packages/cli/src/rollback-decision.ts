// The decision of a one-step rollback (`release rollback` without a release): read the step back
// (rollback-step.ts), show its plan, and say whether to act. It never rolls back itself: the command does, and
// only on `act`, with the input this returns (the release the plan names, expecting the live release it was
// read for). Without --yes it acts only on a yes in a terminal (asked with No as the default); without a
// terminal it refuses (exit 2); --json without --yes only returns the plan. Pure over its inputs, for tests.
import type { CoreCaller } from '@foliwake/core-contract';

import type { RollbackPlan } from './core-types.js';
import { changesNothing, rollbackPlanLines } from './render/rollback-plan.js';
import { StepBackRefused, readStepBack, roleRefusal, stepBackLead, stepBackQuestion } from './rollback-step.js';

/** What `channels.rollback` gets: the plan's release, expecting the live release the plan was read for. */
export type RollbackInput = { site: string; to: string; expect: { live: string } };

export interface StepBackOptions {
  /** `--expect`: the live release the caller saw. */
  expected?: string;
  /** `--yes`: act without asking. */
  yes: boolean;
  /** `--json`: print nothing; without `yes`, only return the plan. */
  json: boolean;
  all?: boolean;
  /** The question in a terminal (null: not a terminal). */
  confirm: ((question: string) => Promise<boolean>) | null;
  log: (line: string) => void;
}

/** `act`: roll back with `input`. `shown`: the plan was the answer. `declined`: the person said no. */
export type StepBackDecision =
  | { kind: 'act'; input: RollbackInput; redirects?: RollbackPlan['redirects'] }
  | { kind: 'shown'; plan: RollbackPlan }
  | { kind: 'declined'; plan: RollbackPlan };

/** No terminal to ask in and no --yes: refused with exit 2, as a usage error. */
export class StepBackNeedsYes extends StepBackRefused {}

const NEEDS_YES = 'Not in a terminal: add --yes to roll back one step without being asked.';

/** Reads the step back, shows it, checks the role and asks; never rolls back. */
export async function decideStepBack(
  core: CoreCaller,
  site: string,
  options: StepBackOptions,
): Promise<StepBackDecision> {
  const step = await readStepBack(core, site, options.expected);
  if (!options.json) {
    options.log(stepBackLead(site, step));
    for (const line of rollbackPlanLines(step.plan, options.all)) options.log(line);
  }
  if (changesNothing(step.plan) || (options.json && !options.yes)) return shown(step.plan);
  const role = await roleRefusal(core, site);
  if (role) throw new StepBackRefused(role);
  if (!options.yes && !(await asked(options.confirm, stepBackQuestion(step)))) return declined(step.plan);
  const input = { site, to: step.plan.to, expect: { live: step.plan.live } };
  const { redirects } = step.plan;
  return redirects?.changes ? { kind: 'act', input, redirects } : { kind: 'act', input };
}

async function asked(confirm: StepBackOptions['confirm'], question: string): Promise<boolean> {
  if (!confirm) throw new StepBackNeedsYes(NEEDS_YES);
  return confirm(question);
}

const shown = (plan: RollbackPlan): StepBackDecision => ({ kind: 'shown', plan });
const declined = (plan: RollbackPlan): StepBackDecision => ({ kind: 'declined', plan });

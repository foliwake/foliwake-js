// What a server answers during the removal of a source, read strictly before anything is shown or done with it: a plan
// that cannot be used is a failure, and never a removal that is done. What follows from a plan is decided by the
// server; only that it does not contradict itself is checked here.
import type { Operation, RemovePlan } from '../core-types.js';
import { harmlessAnswer, isPrintable } from '../lib/plain-text.js';
import { type Check, type Fields, isListOf, isMoment, isObject, isText } from '../media/field-checks.js';
import { CoreFailure, isCoreError } from '../remote/core-failure.js';

const isAmount: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const isFlag: Check = (value) => typeof value === 'boolean';
const isOneOf =
  (words: readonly string[]): Check =>
  (value) =>
    words.includes(value as string);
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const ifGiven =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const isLikeObject =
  (checks: Readonly<Record<string, Check>>): Check =>
  (value) =>
    isObject(value) && wrongIn(value, checks) === null;

/** What is sent back as it came, and shown too: so it has to be one and the same. */
const isExact: Check = (value) => isText(value) && value !== '' && isPrintable(value as string);

const wrongIn = (value: Fields, checks: Readonly<Record<string, Check>>): string | null =>
  Object.keys(checks).find((name) => !checks[name]!(value[name])) ?? null;

const isPage = isLikeObject({ id: isText, path: isText });
const isRefusal = isLikeObject({ code: isText, message: isText, pages: isListOf(isPage), more: isAmount });

const PLAN: Readonly<Record<string, Check>> = {
  plugin: isText,
  next: isOneOf(['blocked', 'remove', 'preview', 'wait', 'done']),
  expect: isLikeObject({ revision: isExact, preview: orNull(isExact), repair: isListOf(isExact) }),
  retired: ifGiven(isLikeObject({ at: isText, by: isText })),
  inSettings: isFlag,
  pages: isLikeObject({ live: isAmount, previewOnly: isAmount, owned: isAmount }),
  preview: ifGiven(isLikeObject({ release: orNull(isText), problem: orNull(isText), checked: isFlag })),
  files: isLikeObject({ snapshots: isAmount, bytes: isAmount, removableAfter: orNull(isMoment) }),
  credentials: isListOf(isText),
  refusals: isListOf(isRefusal),
  warnings: isListOf(isLikeObject({ code: isText, message: isText })),
};

/** Only after a preview was compared, with nothing left to write. */
const isCompared = ({ inSettings, preview }: RemovePlan): boolean =>
  !inSettings && preview?.checked === true && preview.release !== null && preview.problem === null;

const hasNoFiles = ({ files }: RemovePlan): boolean => files.snapshots === 0 && files.bytes === 0;

/** The files wait for the cleanup, or are gone. */
const isOver = (plan: RemovePlan): boolean => isCompared(plan) && (plan.next === 'wait' || hasNoFiles(plan));

/** Whether the rest of the plan allows what it says comes next. */
function isPossible(plan: RemovePlan): boolean {
  const { next, refusals, retired, expect, preview } = plan;
  if ((next === 'blocked') !== refusals.length > 0) return false;
  if (next === 'blocked' || next === 'remove') return true;
  if (retired === undefined || expect.repair.length > 0) return false;
  return next === 'preview' ? preview !== undefined : isOver(plan);
}

function wrongFieldOf(answer: unknown, asked: { site: string; source: string }): string | null {
  if (!isObject(answer)) return 'plan';
  if (answer.site !== asked.site) return 'site';
  if (answer.source !== asked.source) return 'source';
  return wrongIn(answer, PLAN) ?? (isPossible(answer as RemovePlan) ? null : 'next');
}

const unusable = (what: string): CoreFailure =>
  new CoreFailure({
    code: 'SERVER_ANSWER_INVALID',
    category: 'internal',
    retryable: false,
    message: `The server answered ${what}.`,
  });

/** The plan the server answered for this source; anything else is thrown. */
export function planIn(answer: unknown, asked: { site: string; source: string }): RemovePlan {
  const field = wrongFieldOf(answer, asked);
  if (field !== null) throw unusable(`about the removal without a usable "${field}"`);
  return harmlessAnswer(answer as RemovePlan);
}

const OPERATION: Readonly<Record<string, Check>> = {
  id: isExact,
  kind: isText,
  state: isOneOf(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']),
};

/** A preview of the site that the server started, or finished as `id`; anything else is thrown. */
export function previewIn(answer: unknown, site: string, id?: string): Operation {
  const isUsable = isLikeObject({
    ...OPERATION,
    id: id === undefined ? isExact : isOneOf([id]),
    kind: isOneOf(['preview']),
    site: isOneOf([site]),
    error: ifGiven(orNull(isCoreError)),
  });
  if (!isUsable(answer)) throw unusable('about the preview without a usable operation');
  return answer as Operation;
}

/** The preview release that the operation made; null: it names none. */
export function releaseOf({ result }: Operation): string | null {
  const release = isObject(result) ? result.siteRelease : null;
  return typeof release === 'string' ? release : null;
}

/** The latest operations of the site. */
export function operationsIn(answer: unknown, site: string): Operation[] {
  const operations = isObject(answer) ? answer.operations : null;
  if (!isListOf(isLikeObject({ ...OPERATION, site: isOneOf([site]) }))(operations))
    throw unusable('without a usable list of operations');
  return operations as Operation[];
}

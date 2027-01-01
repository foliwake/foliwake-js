// The engine's commands about encrypted copies (`foliwake data backup-check | -send | -status | -fetch`), each run in a
// helper container (../helper.ts). Always with --json: the answer and the failure come in one form, and a person hears
// of the paths of this computer, not of those in the helper.
import { realpathSync } from 'node:fs';

import { type DockerContext, DockerFailure, DockerUsageError } from '../context.js';
import { type HelperImage, type HelperRequest, knowsRemoteCopies, startHelper, withHelper } from '../helper.js';
import { downloadMissing } from '../images.js';
import { type DockerResult, failureText, printable } from '../runner.js';

/** Where the helper has the settings of the bucket: `docker cp` keeps their mode. */
export const SETTINGS_IN_HELPER = '/tmp/backup.env';

/** A small file for the helper. `docker cp` brings it: a mount would need the folder where Docker runs. */
export interface CopiedIn {
  from: string;
  to: string;
}

export interface RemoteRequest extends Pick<HelperRequest, 'instance' | 'image' | 'stopped'> {
  /** The data volume; null (default): the helper gets none. */
  volume?: string | null;
  mounts?: readonly string[];
  isOnline: boolean;
  /** The words after `foliwake data`. */
  args: readonly string[];
  files: readonly CopiedIn[];
}

/** What the engine said: an answer, or a problem. */
export interface EngineAnswer<T> {
  answer: T | null;
  /** Why there is no answer. */
  problem: string | null;
  /** What somebody should know or look at, in both cases. */
  warnings: string[];
}

/** The JSON object that the engine printed. */
export type Said = Record<string, unknown>;

export const isObject = (value: unknown): value is Said => typeof value === 'object' && value !== null;

function jsonIn(text: string): Said | null {
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** The text with the paths of this computer, fit for a terminal. */
function shownHere(text: string, files: readonly CopiedIn[]): string {
  const here = files.reduce((words, { from, to }) => words.replaceAll(to, from), text);
  return here.split('\n').map(printable).join('\n');
}

/** Whether this is the answer of the command that was asked, with the exit code that goes with it. */
export type Accepts = (said: Said, code: number) => boolean;

/** The one place that says what counts as an answer: anything else is a problem, whatever it looks like. */
function answerOf<T>(ran: DockerResult, files: readonly CopiedIn[], accepts: Accepts): EngineAnswer<T> {
  const said = jsonIn(ran.stdout);
  const shown = (text: string): string => shownHere(text, files);
  if (said === null) return { answer: null, problem: shown(failureText(ran)), warnings: [] };
  const warnings = Array.isArray(said.warnings) ? said.warnings.map((line) => shown(String(line))) : [];
  if (isObject(said.error)) {
    return { answer: null, problem: shown(String(said.error.message ?? failureText(ran))), warnings };
  }
  if (accepts(said, ran.code)) return { answer: said as T, problem: null, warnings };
  const why = ran.stderr.trim() === '' ? '' : `: ${shown(failureText(ran))}`;
  const problem = `the engine gave no answer that can be used (exit code ${ran.code})${why}`;
  return { answer: null, problem, warnings };
}

async function copyIn(ctx: DockerContext, helper: string, files: readonly CopiedIn[]): Promise<void> {
  for (const { from, to } of files) {
    const copied = await ctx.docker.run(['cp', realpathSync(from), `${helper}:${to}`]);
    if (copied.code !== 0) throw new DockerFailure(`${from} could not be copied in: ${failureText(copied)}`);
  }
}

/** What to do around the run, while the helper is there. */
export interface RemoteWork {
  /** The name of the step. */
  doing: string;
  accepts: Accepts;
  before?(helper: string): Promise<void>;
  after?(helper: string, hasAnswer: boolean): Promise<void>;
}

/** Runs one command of the engine. It throws when Docker fails; what the engine refuses is in the answer. */
export async function askEngine<T>(
  ctx: DockerContext,
  { files, args, volume = null, ...request }: RemoteRequest,
  { doing, accepts, before, after }: RemoteWork,
): Promise<EngineAnswer<T>> {
  let answer!: EngineAnswer<T>;
  // As root: the settings are a private file of somebody else.
  const helperRequest = { ...request, volume, user: '0', args: ['data', ...args, '--json'] };
  await withHelper(ctx, helperRequest, async (helper) => {
    await copyIn(ctx, helper, files);
    await before?.(helper);
    answer = answerOf<T>(await startHelper(ctx, helper, doing), files, accepts);
    await after?.(helper, answer.answer !== null);
  });
  return answer;
}

/** Refuses an engine from before the encrypted copies. */
export async function requireRemoteCopies(ctx: DockerContext, helper: HelperImage, how: string): Promise<void> {
  await downloadMissing(ctx, [helper.image], helper.platform || undefined);
  if (await knowsRemoteCopies(ctx, helper)) return;
  throw new DockerUsageError(
    `The Foliwake engine of ${helper.image} is older and does not know encrypted copies. Nothing was done; ${how}.`,
  );
}

export function tellWarnings(ctx: DockerContext, warnings: readonly string[]): void {
  for (const line of warnings) ctx.err(`Warning: ${line}`);
}

// Where a person is asked: the question is read from stdin and drawn on stderr, so a command whose stdout goes into a
// pipe or a file can ask too, and nothing of a question gets into its answer. Every question of a command goes here.
import type { Readable, Writable } from 'node:stream';

import { Errors, Flags } from '@oclif/core';

export interface QuestionStreams {
  input: Readable & { isTTY?: boolean };
  output: Writable & { isTTY?: boolean };
}

export const questionStreams = (): QuestionStreams => ({ input: process.stdin, output: process.stderr });

/** Whether somebody can read a question and answer it. */
export const isAttended = ({ input, output }: QuestionStreams = questionStreams()): boolean =>
  input.isTTY === true && output.isTTY === true;

export type Confirm = (question: string) => Promise<boolean>;

/** A yes/no question, No unless `initialValue`; null when nobody can be asked, or `json`: a program reads the answer. */
export function terminalConfirm({ json = false, initialValue = false } = {}): Confirm | null {
  const streams = questionStreams();
  if (json || !isAttended(streams)) return null;
  return async (message) => {
    const { confirm, isCancel } = await import('@clack/prompts');
    const answer = await confirm({ ...streams, message, initialValue });
    return !isCancel(answer) && answer === true;
  };
}

/** Runs before a flag is taken: `--yes=false` would be a yes for oclif, which drops the value or takes it for a name. */
async function plainYes(isGiven: boolean, { argv }: { argv: string[] }): Promise<boolean> {
  const valued = argv.find((word) => word.startsWith('--yes='));
  if (valued === undefined) return isGiven;
  process.exitCode = 2; // with --json oclif exits 1 otherwise, whatever the error says
  throw new Errors.CLIError(`${valued}: --yes takes no value; leave it out to say no. Nothing was changed.`, {
    exit: 2,
  });
}

/** The `--yes` of every command that has one. */
export const yesFlag = (description: string) => ({ yes: Flags.boolean({ description, parse: plainYes }) });

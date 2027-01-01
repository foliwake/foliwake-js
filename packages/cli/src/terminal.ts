// Where a person is asked: the question is read from stdin and drawn on stderr, so a command whose stdout goes into a
// pipe or a file can ask too, and nothing of a question gets into its answer. `foliwake create` and `foliwake docker`
// draw theirs on stdout. Whether anybody can be asked is always decided by the streams that the question goes to.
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

/** The same for a command with --interactive: it only turns the questions off, and asks nobody who is not there. */
export const mayAsk = (interactive: boolean | undefined, streams: QuestionStreams): boolean =>
  interactive !== false && isAttended(streams);

export type Confirm = (question: string) => Promise<boolean>;

/** A yes/no question, No unless `initialValue`; null when nobody can be asked, or with `json`, for a program. */
export function terminalConfirm({ json = false, initialValue = false } = {}): Confirm | null {
  const streams = questionStreams();
  if (json || !isAttended(streams)) return null;
  return async (message) => {
    const { confirm, isCancel } = await import('@clack/prompts');
    const answer = await confirm({ ...streams, message, initialValue });
    return !isCancel(answer) && answer === true;
  };
}

/** Runs before the flag is taken: oclif reads `--yes=false` as a yes, and drops the value or takes it for a name. */
export function plainSwitch(name: string) {
  return async (isGiven: boolean, { argv }: { argv: string[] }): Promise<boolean> => {
    const valued = argv.find((word) => word.startsWith(`--${name}=`));
    if (valued === undefined) return isGiven;
    process.exitCode = 2; // with --json oclif exits 1 otherwise, whatever the error says
    throw new Errors.CLIError(`${valued}: --${name} takes no value; leave it out to say no. Nothing was changed.`, {
      exit: 2,
    });
  };
}

/** The `--yes` of every command that has one. */
export const yesFlag = (description: string) => ({ yes: Flags.boolean({ description, parse: plainSwitch('yes') }) });

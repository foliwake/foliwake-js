// How the person who reads the output runs this tool: `foliwake …`, or `npx foliwake …` when npx (or pnpm dlx, bunx,
// yarn dlx) fetched it for this one run, or when it is a dependency of the project they are in: then there may be no
// `foliwake` command on their computer.
//
// It is told from the folder of the running package: the one-off runners keep what they fetch in folders of their own
// (`…/_npx/<hash>/…`), and a dependency is in the node_modules of the present folder or of one above it. Every other
// copy is called `foliwake`, also one that is not recognised: a global install, a checkout. What a program or a log
// gets stays `foliwake` too: with --json, and when neither stdout nor stderr is a terminal.
import { type Runner, ownRunner } from './update/install-method.js';

/** The name of the command, of its project file and of its settings, however it is run. */
export const CLI_NAME = 'foliwake';

export interface Reading {
  /** What runs this copy; null: it is a command of the computer. */
  runner: Runner | null;
  argv: readonly string[];
  /** stdout or stderr is a terminal. */
  isAttended: boolean;
}

export function typedCommand({ runner, argv, isAttended }: Reading): string {
  const isForPerson = isAttended && !argv.includes('--json');
  return runner !== null && isForPerson ? `${runner} ${CLI_NAME}` : CLI_NAME;
}

export const ownCommand = (): string =>
  typedCommand({
    runner: ownRunner(),
    argv: process.argv,
    isAttended: process.stdout.isTTY === true || process.stderr.isTTY === true,
  });

// The context of a `foliwake docker …` run (or of `dev` in Docker) from this process: the real docker
// CLI, stdin/stdout, the environment; and the exit code of each failure the docker module throws.
import type { DockerContext } from './context.js';
import { DockerCancelled, DockerFailure, DockerUsageError } from './context.js';
import { DockerMissing, execDocker } from './runner.js';
import { cliVersion } from '../version.js';

/**
 * This process as a DockerContext; questions only when `interactive` (default: a terminal). `plain`: no progress is
 * drawn, only lines are printed (--json).
 */
export function processDockerContext(interactive: boolean | undefined, plain = false): DockerContext {
  const terminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
  return {
    docker: execDocker,
    env: process.env,
    out: (line = '') => void process.stdout.write(`${line}\n`),
    err: (line = '') => void process.stderr.write(`${line}\n`),
    progress: { output: process.stderr, plain },
    interactive: interactive ?? terminal,
    prompts: { input: process.stdin, output: process.stdout },
    cliVersion: cliVersion(),
  };
}

/** What to print and the exit code for an error of the docker module, or null for any other error. */
export function dockerExit(error: unknown): { message: string; code: number } | null {
  if (error instanceof DockerUsageError) return { message: error.message, code: 2 };
  if (error instanceof DockerCancelled) return { message: 'Cancelled; nothing more was changed.', code: 130 };
  if (error instanceof DockerFailure || error instanceof DockerMissing) return { message: error.message, code: 1 };
  return null;
}

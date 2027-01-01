// The npm that `foliwake update` runs, and how it is run. It is an absolute executable: npm beside the running
// Node.js first (the npm whose global folder this CLI is in), else the first executable `npm` in an absolute folder
// of PATH (relative folders are skipped). It runs in a folder of the global install itself (`<prefix>/lib`, above
// the global node_modules), never in the folder `foliwake update` was started in, so that no project's settings or
// files take part: the question for the global folder and the install see the same surroundings.
// Only macOS and Linux: elsewhere `foliwake update` gives advice and runs nothing (update-plan.ts).
import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

export interface ExecutableSearch {
  env: NodeJS.ProcessEnv;
  execPath: string;
  /** A regular file this user may execute. */
  isExecutable(file: string): boolean;
}

/** A regular file with the execute permission for this user. */
export function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The absolute folders of PATH, in order. */
const pathFolders = (env: NodeJS.ProcessEnv): string[] =>
  (env.PATH ?? '').split(':').filter((folder) => folder !== '' && path.posix.isAbsolute(folder));

/** The absolute npm executable to run, or null when none is found (POSIX paths). */
export function findNpm({ env, execPath, isExecutable }: ExecutableSearch): string | null {
  const folders = [path.posix.dirname(execPath), ...pathFolders(env)];
  return folders.map((folder) => path.posix.join(folder, 'npm')).find(isExecutable) ?? null;
}

/** The folder npm runs in for a global folder: the one above it (`<prefix>/lib`; POSIX paths). */
export const npmFolderFor = (globalFolder: string): string => path.posix.dirname(globalFolder);

/** A package manager naming its global folder takes well under this. */
const QUERY_TIMEOUT_MS = 30_000;

/** `npm root --global` run in `cwd`: the global node_modules npm names; null when it fails or takes too long. */
export function npmGlobalRoot(executable: string, cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const stdio: ['ignore', 'pipe', 'ignore'] = ['ignore', 'pipe', 'ignore'];
    const child = spawn(executable, ['root', '--global'], { cwd, stdio, timeout: QUERY_TIMEOUT_MS });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? (output.trim().split('\n').at(-1) ?? null) : null));
  });
}

/** npm with `args` in `cwd` and this terminal (its output on stderr with --json); 127 when it cannot start. */
export function runNpm(executable: string, args: string[], cwd: string, json: boolean): Promise<number> {
  const stdio: [number, number, number] = json ? [0, 2, 2] : [0, 1, 2];
  return new Promise((resolve) => {
    const child = spawn(executable, args, { cwd, stdio });
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

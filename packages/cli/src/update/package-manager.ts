// The package manager that `foliwake update` runs, as an absolute executable: never a bare name that a shell
// would look up, which on Windows starts with the current folder. npm is taken beside the running Node.js first
// (the npm whose global folder this CLI is in); otherwise the absolute folders of PATH are searched, relative
// ones skipped. On Windows `.exe` is started directly and a `.cmd` launcher through cmd.exe with a command line
// of checked parts only. No executable found, or a part that cannot be passed safely: nothing is run.
import path from 'node:path';

import type { Manager } from './install-method.js';

export interface ExecutableSearch {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  execPath: string;
  isFile(file: string): boolean;
}

/** The launchers looked for on Windows; `.bat` and the other PATHEXT kinds are not. */
const WINDOWS_EXTENSIONS = ['.exe', '.cmd'];

const pathOf = (platform: NodeJS.Platform) => (platform === 'win32' ? path.win32 : path.posix);

function candidates(folder: string, name: string, platform: NodeJS.Platform): string[] {
  const join = pathOf(platform).join;
  if (platform !== 'win32') return [join(folder, name)];
  return WINDOWS_EXTENSIONS.map((extension) => join(folder, name + extension));
}

/** The absolute folders of PATH (`Path` on Windows), in order. */
function pathFolders({ env, platform }: ExecutableSearch): string[] {
  const value = (platform === 'win32' ? (env.Path ?? env.PATH) : env.PATH) ?? '';
  const delimiter = platform === 'win32' ? ';' : ':';
  return value.split(delimiter).filter((folder) => folder !== '' && pathOf(platform).isAbsolute(folder));
}

/** The absolute executable of `manager`, or null when none is found. */
export function findExecutable(manager: Manager, search: ExecutableSearch): string | null {
  const { platform, execPath, isFile } = search;
  const beside = manager === 'npm' ? [pathOf(platform).dirname(execPath)] : [];
  for (const folder of [...beside, ...pathFolders(search)]) {
    const found = candidates(folder, manager, platform).find(isFile);
    if (found) return found;
  }
  return null;
}

/** A path cmd.exe takes as it is between quotes: no quote, `%`, `!`, `^`, `&`, `|`, `<`, `>` or line break. */
const SAFE_FOR_CMD = /^[^"%!\r\n\0^&|<>]+$/;
const SAFE_ARGUMENT = /^[A-Za-z0-9@/._+:-]+$/;

/** The cmd.exe command line of a `.cmd` launcher and its arguments; null when a part cannot be passed safely. */
export function cmdLine(executable: string, args: readonly string[]): string | null {
  if (!SAFE_FOR_CMD.test(executable) || !args.every((arg) => SAFE_ARGUMENT.test(arg))) return null;
  return [`"${executable}"`, ...args].join(' ');
}

/** How to start an executable: its program and arguments, and whether that needs a shell (a `.cmd`). */
export type Launch = { program: string; args: string[]; shell: boolean };

export function launchOf(executable: string, args: readonly string[], platform: NodeJS.Platform): Launch | null {
  if (platform !== 'win32' || !executable.toLowerCase().endsWith('.cmd')) {
    return { program: executable, args: [...args], shell: false };
  }
  const line = cmdLine(executable, args);
  return line === null ? null : { program: line, args: [], shell: true };
}

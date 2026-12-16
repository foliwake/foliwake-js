// Which site configuration `foliwake index build` reads for its check against credential values: --config, then
// FOLIWAKE_CONFIG, then ./foliwake.config.json. The order, the names and the refusals are the engine's
// (its src/cli/config-file.ts). One thing is simpler here: the engine asks a person to trust a found file that names
// credentials, because its commands send their values to addresses in the same file. This command sends nothing.
import { lstatSync, statSync } from 'node:fs';
import path from 'node:path';

import { COMMAND, setting } from '../settings.js';

export const CONFIG_FILE_NAME = `${COMMAND}.config.json`;

/** A configuration that cannot be used. */
export class ConfigError extends Error {
  constructor(file: string, problem: string) {
    super(`${file}: ${problem}`);
  }
}

export interface ConfigChoice {
  /** Absolute path. */
  file: string;
  source: 'flag' | 'env' | 'folder';
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? (error as Error).message;

function unreadable(detail: string): Error {
  const message =
    `Cannot tell whether ./${CONFIG_FILE_NAME} in this folder can be used (${detail}). ` +
    'Fix it, or run the build from another folder.';
  return Object.assign(new Error(message), { code: 'CONFIG_UNREADABLE' });
}

function isPresent(file: string): boolean {
  try {
    lstatSync(file); // a link whose target is missing is there, and unreadable
    return true;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return false;
    throw unreadable(codeOf(error));
  }
}

function isRegularFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch (error) {
    throw unreadable(codeOf(error) === 'ENOENT' ? 'it is a link to a missing file' : codeOf(error));
  }
}

/** The configuration file in `cwd`, or null when there is none. */
export function folderConfig(cwd: string): string | null {
  const file = path.join(cwd, CONFIG_FILE_NAME);
  if (!isPresent(file)) return null;
  if (!isRegularFile(file)) throw unreadable('it is not a file');
  return file;
}

/** The configuration to use, or null when none is named and the folder has none. */
export function chooseConfig(flag: string | undefined, { env }: { env: NodeJS.ProcessEnv; announce: boolean }) {
  const cwd = process.cwd();
  const choice = (file: string, source: ConfigChoice['source']): ConfigChoice => ({
    file: path.resolve(cwd, file),
    source,
  });
  if (flag) return choice(flag, 'flag');
  const named = setting('CONFIG', env);
  if (named !== undefined) return choice(named, 'env');
  const found = folderConfig(cwd);
  return found === null ? null : choice(found, 'folder');
}

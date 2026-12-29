// The flags of the `foliwake asset` commands that look into the working files here, which only the engine reads.
import { UsageError } from './asset-command.js';
import { NEEDS_ENGINE, localFlag } from './core-flags.js';
import { localRuntime } from './local-runtime.js';

export const workingFlags = {
  config: localFlag(
    'config',
    'project configuration of the working files (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json)',
    'a local project configuration',
  ),
  content: localFlag(
    'content',
    "read the working files of this folder instead of the project's content sources",
    'a folder of working files',
  ),
};

export interface WorkingFlags {
  config?: string | undefined;
  content?: string | undefined;
}

/** Refuses a flag that names working files when nothing here can read them. */
export function requireEngineFor(flags: WorkingFlags): void {
  for (const name of ['config', 'content'] as const) {
    if (flags[name] !== undefined && localRuntime() === null) throw new UsageError(`--${name} ${NEEDS_ENGINE}`);
  }
}

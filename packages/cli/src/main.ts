// The `foliwake` command of @foliwake/cli: oclif over the commands in dist/commands. People also write flags
// before the command words (`foliwake --server x whoami`); those are moved behind the words first.
// `preview` and `publish` are the linked folder's (`project preview|publish`). The update notices
// (update/notices.ts) are shown when the process exits.
import { Config, flush, handle, run, settings } from '@oclif/core';

import { commandWordsFirst, engineOnlyProject, projectCommand } from './command-words.js';
import { NEEDS_ENGINE } from './core-flags.js';
import { startUpdateNotices } from './update/notices.js';

/** The command line for oclif: as given, or with the command words moved before the flags given first. */
export async function forOclif(argv: string[]): Promise<string[]> {
  const project = projectCommand(argv);
  if (project) return project;
  if (!argv.slice(0, 2).some((arg) => arg.startsWith('-'))) return argv;
  const config = await Config.load(import.meta.url);
  const optionFlags = config.commands.flatMap((command) =>
    Object.entries(command.flags)
      .filter(([, flag]) => flag.type === 'option')
      .map(([name]) => name),
  );
  const valueFlags = new Set(optionFlags);
  const ids = new Set(config.commands.map((command) => command.id));
  return commandWordsFirst(argv, (name) => valueFlags.has(name), ids) ?? argv;
}

/** Runs one command line; resolves to its exit code. */
export async function main(argv: string[]): Promise<number> {
  // The package runs from dist/; oclif must not look for TypeScript sources beside it.
  settings.enableAutoTranspile = false;
  const engineFlag = engineOnlyProject(argv);
  if (engineFlag) {
    process.stderr.write(`${argv[0]} ${engineFlag} ${NEEDS_ENGINE}\n`);
    return 2;
  }
  try {
    // Normalized once: the notices see the command words as oclif runs them (`--check update` is `update`).
    const line = await forOclif(argv);
    startUpdateNotices(line);
    await run(line, import.meta.url);
    await flush();
    return Number(process.exitCode ?? 0);
  } catch (error) {
    await handle(error instanceof Error ? error : new Error(String(error)));
    return 1;
  }
}

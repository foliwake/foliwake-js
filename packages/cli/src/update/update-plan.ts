// What updating the CLI to a version means for each install method: the command that installs it, whether
// `foliwake update` runs that command itself, and what to tell people when it does not.
import { COMMAND } from '../settings.js';
import type { InstallMethod, Manager, Runner } from './install-method.js';
import { PACKAGE_NAME } from './npm-latest.js';

export interface UpdatePlan {
  /** The command that installs the version; null when there is nothing to install (a one-off run). */
  command: string[] | null;
  /** True when `foliwake update` runs `command` itself: a global install only. */
  runs: boolean;
  /** Said instead of running the command; empty when it runs. */
  advice: string;
}

const GLOBAL_ADD: Record<Manager, string[]> = {
  npm: ['npm', 'install', '--global'],
  pnpm: ['pnpm', 'add', '--global'],
  yarn: ['yarn', 'global', 'add'],
  bun: ['bun', 'add', '--global'],
};

const DEV_ADD: Record<Manager, string[]> = {
  npm: ['npm', 'install', '--save-dev'],
  pnpm: ['pnpm', 'add', '--save-dev'],
  yarn: ['yarn', 'add', '--dev'],
  bun: ['bun', 'add', '--dev'],
};

/** `npx @foliwake/cli@latest`, as each runner writes it. */
export const latestRun = (runner: Runner): string => `${runner} ${PACKAGE_NAME}@latest`;

/** A command as people type it. */
export const commandLine = (command: readonly string[]): string => command.join(' ');

function projectAdvice(project: string, command: string[]): string {
  return (
    `This @foliwake/cli is a dependency of the project in ${project}; \`${COMMAND} update\` does not change ` +
    `a project's dependencies. Update it there: \`${commandLine(command)}\` (then commit the lockfile).`
  );
}

function oneOffAdvice(runner: Runner): string {
  return (
    `This @foliwake/cli runs through ${runner}: nothing is installed to update. \`${latestRun(runner)} …\` ` +
    `runs the latest; without a version ${runner} may keep using the copy it has cached.`
  );
}

function unknownAdvice(command: string[]): string {
  return (
    'How this @foliwake/cli was installed is not known (a checkout of the repository, a link, or another ' +
    `layout), so it is not updated here. A global install with npm: \`${commandLine(command)}\`.`
  );
}

/** The plan of an update to `version` for this install method. */
export function updatePlan(method: InstallMethod, version: string): UpdatePlan {
  const spec = `${PACKAGE_NAME}@${version}`;
  if (method.kind === 'global') return { command: [...GLOBAL_ADD[method.manager], spec], runs: true, advice: '' };
  if (method.kind === 'project') {
    const command = [...DEV_ADD[method.manager], spec];
    return { command, runs: false, advice: projectAdvice(method.project, command) };
  }
  if (method.kind === 'one-off') return { command: null, runs: false, advice: oneOffAdvice(method.runner) };
  const command = [...GLOBAL_ADD.npm, spec];
  return { command, runs: false, advice: unknownAdvice(command) };
}

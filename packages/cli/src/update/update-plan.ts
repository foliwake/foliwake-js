// What updating the CLI to a version means for each install method: the command that installs it, whether
// `foliwake update` runs that command itself, and what to tell people when it does not. It runs a command only for a
// global install of npm on a POSIX system, where npm can be asked which global folder it installs into. pnpm, Yarn
// and Bun global installs, and every install on Windows, get their exact command as advice.
import { COMMAND } from '../settings.js';
import type { DependencyField, InstallMethod, Manager, Runner } from './install-method.js';
import { PACKAGE_NAME } from './npm-latest.js';

export interface UpdatePlan {
  /** The command that installs the version; null when there is none to name (a one-off run, an unlisted one). */
  command: string[] | null;
  /** True when `foliwake update` runs `command` itself: a global install of npm, not on Windows. */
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

/** The command that adds a dependency to the field that lists it already (so that it is not moved). */
const PROJECT_ADD: Record<DependencyField, Record<Manager, string[]>> = {
  dependencies: {
    npm: ['npm', 'install', '--save-prod'],
    pnpm: ['pnpm', 'add', '--save-prod'],
    yarn: ['yarn', 'add'],
    bun: ['bun', 'add'],
  },
  devDependencies: {
    npm: ['npm', 'install', '--save-dev'],
    pnpm: ['pnpm', 'add', '--save-dev'],
    yarn: ['yarn', 'add', '--dev'],
    bun: ['bun', 'add', '--dev'],
  },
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

function unlistedAdvice(project: string): string {
  return (
    `This @foliwake/cli is installed in the project in ${project}, but its package.json does not list it ` +
    '(a workspace member, or a dependency of another package). Update it in the package.json that lists it, ' +
    `with that project's package manager; \`${COMMAND} update\` does not change a project's dependencies.`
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

function globalAdvice(manager: Manager, platform: NodeJS.Platform, command: string[]): string {
  const why =
    platform === 'win32'
      ? `On Windows \`${COMMAND} update\` does not run a package manager`
      : `\`${COMMAND} update\` runs only npm itself, whose global folder it can check`;
  return `This @foliwake/cli is a global install of ${manager}. ${why}; update it with: \`${commandLine(command)}\``;
}

/** The plan of an update to `version` for this install method on `platform`. */
export function updatePlan(method: InstallMethod, version: string, platform: NodeJS.Platform): UpdatePlan {
  const spec = `${PACKAGE_NAME}@${version}`;
  if (method.kind === 'global') {
    const command = [...GLOBAL_ADD[method.manager], spec];
    if (method.manager === 'npm' && platform !== 'win32') return { command, runs: true, advice: '' };
    return { command, runs: false, advice: globalAdvice(method.manager, platform, command) };
  }
  if (method.kind === 'project') {
    if (method.field === null) return { command: null, runs: false, advice: unlistedAdvice(method.project) };
    const command = [...PROJECT_ADD[method.field][method.manager], spec];
    return { command, runs: false, advice: projectAdvice(method.project, command) };
  }
  if (method.kind === 'one-off') return { command: null, runs: false, advice: oneOffAdvice(method.runner) };
  const command = [...GLOBAL_ADD.npm, spec];
  return { command, runs: false, advice: unknownAdvice(command) };
}

// `foliwake update`: the steps from "which version is installed, and how" to the install of the latest one.
// Only a global install is updated here, with its own package manager and never with sudo. A project's
// dependency, a one-off run and an unknown layout get advice instead. Everything outside (the registry, the
// terminal question, the package manager) comes in `SelfUpdateDeps`, so tests run it without a network.
import type { InstallMethod } from './install-method.js';
import { methodName } from './install-method.js';
import { isUpdate } from './semver.js';
import { commandLine, updatePlan } from './update-plan.js';

export interface SelfUpdateDeps {
  current: string;
  method: InstallMethod;
  /** The latest version on npm; null when the registry cannot be read. */
  latest(): Promise<string | null>;
  /** Whether this user may write in `folder` (npm's global folder). */
  writable(folder: string): boolean;
  /** Asks to go on; null without a terminal. */
  confirm: ((question: string) => Promise<boolean>) | null;
  /** Runs a command with this terminal; resolves to its exit code. */
  exec(command: string[]): Promise<number>;
  /** The version installed now, read again after the update; null when it cannot be read. */
  installedVersion(): string | null;
  log(line: string): void;
}

export interface SelfUpdateRequest {
  /** `--check`: report only. */
  check: boolean;
  /** `--yes`: run without the question. */
  yes: boolean;
  json: boolean;
}

/** What `foliwake update --json` prints; `exitCode` is the command's. */
export interface SelfUpdateResult {
  current: string;
  latest: string;
  method: string;
  /** The command that installs the latest version; null when there is none (latest already, a one-off run). */
  command: string | null;
  updated: boolean;
  exitCode: number;
}

/** Stops the command before anything is installed: its message and exit code. */
export class SelfUpdateRefused extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
  ) {
    super(message);
  }
}

const NO_REGISTRY = 'The npm registry did not answer with the latest version of @foliwake/cli; nothing was changed.';

const notWritable = (folder: string, command: string): string =>
  `npm's global folder ${folder} is not writable by you, so \`foliwake update\` does not run \`${command}\` ` +
  '(it never uses sudo). Run it yourself with the rights that folder needs, or use a Node.js version manager ' +
  '(nvm, fnm, Volta) that keeps global packages in your home folder.';

const needsYes = (command: string): string =>
  `Not a terminal (or --json): pass --yes to run \`${command}\` without being asked.`;

function updatedLine(installed: string | null, before: string): string {
  if (installed !== null && installed !== before) return `Updated @foliwake/cli to ${installed}.`;
  return 'The package manager finished; `foliwake --version` shows the version now installed.';
}

/** Runs `foliwake update`: see the file's header. Throws SelfUpdateRefused before any install it refuses. */
export async function selfUpdate(request: SelfUpdateRequest, deps: SelfUpdateDeps): Promise<SelfUpdateResult> {
  const { current, method, log } = deps;
  const latest = await deps.latest();
  if (latest === null) throw new SelfUpdateRefused(NO_REGISTRY, 1);
  const result: SelfUpdateResult = {
    current,
    latest,
    method: methodName(method),
    command: null,
    updated: false,
    exitCode: 0,
  };
  if (!isUpdate(latest, current)) {
    log(`@foliwake/cli ${current} is the latest version.`);
    return result;
  }
  const plan = updatePlan(method, latest);
  log(`@foliwake/cli ${current} is installed (${result.method}); the latest is ${latest}.`);
  if (!plan.runs || plan.command === null) {
    log(plan.advice);
    return { ...result, command: plan.command && commandLine(plan.command) };
  }
  const command = commandLine(plan.command);
  if (request.check) {
    log(`\`foliwake update\` would run: ${command}`);
    return { ...result, command };
  }
  if (method.kind === 'global' && method.manager === 'npm' && !deps.writable(method.folder)) {
    log(notWritable(method.folder, command));
    return { ...result, command, exitCode: 1 };
  }
  if (!(await confirmed(request, deps, command))) {
    log('Cancelled; nothing was changed.');
    return { ...result, command, exitCode: 1 };
  }
  return install(plan.command, { ...result, command }, deps);
}

/** --yes, else the terminal's answer; without a terminal (or with --json) --yes is needed. */
async function confirmed(request: SelfUpdateRequest, deps: SelfUpdateDeps, command: string): Promise<boolean> {
  if (request.yes) return true;
  if (request.json || deps.confirm === null) throw new SelfUpdateRefused(needsYes(command), 2);
  return deps.confirm(`Run \`${command}\`?`);
}

async function install(argv: string[], result: SelfUpdateResult, deps: SelfUpdateDeps): Promise<SelfUpdateResult> {
  deps.log(`Running: ${result.command}`);
  const exitCode = await deps.exec(argv);
  if (exitCode !== 0) {
    deps.log(`\`${result.command}\` failed (exit ${exitCode}); @foliwake/cli ${result.current} stays installed.`);
    return { ...result, exitCode };
  }
  deps.log(updatedLine(deps.installedVersion(), result.current));
  return { ...result, updated: true };
}

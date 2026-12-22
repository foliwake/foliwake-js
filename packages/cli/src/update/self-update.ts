// `foliwake update`: the steps from "which version is installed, and how" to the install of the latest one.
// Only a global install is updated here, with its own package manager and never with sudo, and only after the
// manager has been found as an absolute executable whose global folder is the one this CLI is in. A project's
// dependency, a one-off run and an unknown layout get advice instead. After the install the version in that
// global folder is read again: only the latest version there counts as updated. Everything outside (the registry,
// the terminal question, the package manager) comes in `SelfUpdateDeps`, so tests run it without a network.
import type { InstallMethod, Manager } from './install-method.js';
import { methodName } from './install-method.js';
import { isUpdate, parseVersion } from './semver.js';
import { commandLine, updatePlan } from './update-plan.js';

export interface SelfUpdateDeps {
  current: string;
  method: InstallMethod;
  /** The latest version on npm; null when the registry cannot be read. */
  latest(): Promise<string | null>;
  /** Whether this user may write in `folder` (the manager's global folder). */
  writable(folder: string): boolean;
  /** The manager's absolute executable; null when none is found. */
  findManager(manager: Manager): string | null;
  /** Whether `executable` reports `folder` as its global node_modules (asked of the manager itself). */
  ownsFolder(executable: string, manager: Manager, folder: string): Promise<boolean>;
  /** Asks to go on; null without a terminal. */
  confirm: ((question: string) => Promise<boolean>) | null;
  /** Runs the manager with this terminal; resolves to its exit code. */
  exec(executable: string, args: string[]): Promise<number>;
  /** The version of @foliwake/cli in a global folder now; null when it cannot be read. */
  installedVersion(folder: string): string | null;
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
  /** True only when the latest version was read back from the global folder after the install. */
  updated: boolean;
  /** The version read back after the install; null when nothing was installed or it could not be read. */
  installed: string | null;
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

const notWritable = (manager: Manager, folder: string, command: string): string =>
  `${manager}'s global folder ${folder} is not writable by you, so \`foliwake update\` does not run \`${command}\` ` +
  '(it never uses sudo). Run it yourself with the rights that folder needs, or use a Node.js version manager ' +
  '(nvm, fnm, Volta) that keeps global packages in your home folder.';

const noManager = (manager: Manager, command: string): string =>
  `${manager} was not found in the folder of this Node.js or in the absolute folders of PATH, so ` +
  `\`foliwake update\` does not run it. Run it yourself: \`${command}\`.`;

const otherFolder = (manager: Manager, folder: string, command: string): string =>
  `${manager} does not name ${folder}, where this CLI is installed, as its global folder (another Node.js or ` +
  `another configuration), so \`foliwake update\` does not run it. Run it yourself: \`${command}\`.`;

const needsYes = (command: string): string =>
  `Not a terminal (or --json): pass --yes to run \`${command}\` without being asked.`;

/** Why `latest` is no update for `current`: the same, older, a prerelease, or not comparable. */
export function noUpdateLine(latest: string, current: string): string {
  const next = parseVersion(latest);
  const now = parseVersion(current);
  if (!next || !now) return `@foliwake/cli ${current} cannot be compared with npm's latest (${latest}); no update.`;
  if (latest === current) return `@foliwake/cli ${current} is the latest version.`;
  if (next.prerelease.length > 0 && now.prerelease.length === 0) {
    return `npm's latest is the prerelease ${latest}, which is offered only to a prerelease; ${current} stays.`;
  }
  return `@foliwake/cli ${current} is not older than npm's latest (${latest}); no update.`;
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
    installed: null,
    exitCode: 0,
  };
  if (!isUpdate(latest, current)) {
    log(noUpdateLine(latest, current));
    return result;
  }
  const plan = updatePlan(method, latest);
  log(`@foliwake/cli ${current} is installed (${result.method}); the latest is ${latest}.`);
  if (!plan.runs || plan.command === null || method.kind !== 'global') {
    log(plan.advice);
    return { ...result, command: plan.command && commandLine(plan.command) };
  }
  const command = commandLine(plan.command);
  if (request.check) {
    log(`\`foliwake update\` would run: ${command}`);
    return { ...result, command };
  }
  return globalUpdate({ ...method, args: plan.command.slice(1) }, request, deps, { ...result, command });
}

type GlobalTarget = { manager: Manager; folder: string; args: string[] };

/** The checks before a global install, the question, the install and the version read back. */
async function globalUpdate(
  target: GlobalTarget,
  request: SelfUpdateRequest,
  deps: SelfUpdateDeps,
  result: SelfUpdateResult & { command: string },
): Promise<SelfUpdateResult> {
  requireAnswer(request, deps, result.command);
  const refusal = await refusalOf(target, deps, result.command);
  if (typeof refusal === 'string') {
    deps.log(refusal);
    return { ...result, exitCode: 1 };
  }
  if (!(await confirmed(request, deps, result.command))) {
    deps.log('Cancelled; nothing was changed.');
    return { ...result, exitCode: 1 };
  }
  return install(refusal.executable, target, deps, result);
}

/** Why the install is not run (a line to say), or the manager's executable when it may be. */
async function refusalOf(
  { manager, folder }: GlobalTarget,
  deps: SelfUpdateDeps,
  command: string,
): Promise<string | { executable: string }> {
  if (!deps.writable(folder)) return notWritable(manager, folder, command);
  const executable = deps.findManager(manager);
  if (executable === null) return noManager(manager, command);
  if (!(await deps.ownsFolder(executable, manager, folder))) return otherFolder(manager, folder, command);
  return { executable };
}

/** Without a terminal (or with --json) --yes is needed: refused before anything is run, the manager too. */
function requireAnswer(request: SelfUpdateRequest, deps: SelfUpdateDeps, command: string): void {
  if (request.yes) return;
  if (request.json || deps.confirm === null) throw new SelfUpdateRefused(needsYes(command), 2);
}

/** --yes, else the terminal's answer. */
async function confirmed(request: SelfUpdateRequest, deps: SelfUpdateDeps, command: string): Promise<boolean> {
  if (request.yes || deps.confirm === null) return request.yes;
  return deps.confirm(`Run \`${command}\`?`);
}

async function install(
  executable: string,
  { folder, args }: GlobalTarget,
  deps: SelfUpdateDeps,
  result: SelfUpdateResult & { command: string },
): Promise<SelfUpdateResult> {
  deps.log(`Running: ${[executable, ...args].join(' ')}`);
  const exitCode = await deps.exec(executable, args);
  const installed = deps.installedVersion(folder);
  if (exitCode !== 0) {
    deps.log(`\`${result.command}\` failed (exit ${exitCode}). ${foundLine(folder, installed)}`);
    return { ...result, installed, exitCode };
  }
  if (installed === result.latest) {
    deps.log(`Updated @foliwake/cli to ${installed} in ${folder}.`);
    return { ...result, installed, updated: true };
  }
  deps.log(`The package manager finished, but the update is not verified: ${foundLine(folder, installed)}`);
  return { ...result, installed, exitCode: 1 };
}

function foundLine(folder: string, installed: string | null): string {
  if (installed === null) return `No version of @foliwake/cli could be read in ${folder}.`;
  return `${folder} has @foliwake/cli ${installed}.`;
}

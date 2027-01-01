// `foliwake update`: the steps from "which version is installed, and how" to the install of the latest one.
// Only a global install of npm on macOS or Linux is updated here (update-plan.ts), never with sudo, and only after
// npm has been found as an absolute executable that names the global folder this CLI is in. npm runs in a folder of
// that global install, not in the folder the command was started in (package-manager.ts). Every other install gets
// advice. After the install the version in that global folder is read again: only the latest version there counts
// as updated. Everything outside (the registry, the terminal question, npm) comes in `SelfUpdateDeps`, so tests run
// it without a network.
import type { InstallMethod } from './install-method.js';
import { methodName } from './install-method.js';
import { npmFolderFor } from './package-manager.js';
import { isUpdate, parseVersion } from './semver.js';
import { commandLine, updatePlan } from './update-plan.js';
import { COMMAND } from '../settings.js';

export interface SelfUpdateDeps {
  current: string;
  method: InstallMethod;
  platform: NodeJS.Platform;
  /** The latest version on npm; null when the registry cannot be read. */
  latest(): Promise<string | null>;
  /** Whether this user may write in `folder` (npm's global folder). */
  writable(folder: string): boolean;
  /** npm's absolute executable; null when none is found. */
  findNpm(): string | null;
  /** Whether `executable`, run in `cwd`, names `folder` as its global node_modules. */
  ownsFolder(executable: string, folder: string, cwd: string): Promise<boolean>;
  /** Asks to go on; null without a terminal. */
  confirm: ((question: string) => Promise<boolean>) | null;
  /** Runs npm in `cwd` with this terminal; resolves to its exit code. */
  exec(executable: string, args: string[], cwd: string): Promise<number>;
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

const notWritable = (folder: string, command: string): string =>
  `npm's global folder ${folder} is not writable by you, so \`${COMMAND} update\` does not run \`${command}\` ` +
  '(it never uses sudo). Run it yourself with the rights that folder needs, or use a Node.js version manager ' +
  '(nvm, fnm, Volta) that keeps global packages in your home folder.';

const noNpm = (command: string): string =>
  'No executable npm was found beside this Node.js or in the absolute folders of PATH, so ' +
  `\`${COMMAND} update\` does not run it. Run it yourself: \`${command}\`.`;

const otherFolder = (folder: string, command: string): string =>
  `npm does not name ${folder}, where this CLI is installed, as its global folder (another Node.js or ` +
  `another configuration), so \`${COMMAND} update\` does not run it. Run it yourself: \`${command}\`.`;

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
  const plan = updatePlan(method, latest, deps.platform);
  log(`@foliwake/cli ${current} is installed (${result.method}); the latest is ${latest}.`);
  if (!plan.runs || plan.command === null || method.kind !== 'global') {
    log(plan.advice);
    return { ...result, command: plan.command && commandLine(plan.command) };
  }
  const command = commandLine(plan.command);
  if (request.check) {
    log(`\`${COMMAND} update\` would run: ${command}`);
    return { ...result, command };
  }
  const target = { folder: method.folder, cwd: npmFolderFor(method.folder), args: plan.command.slice(1) };
  return globalUpdate(target, request, deps, { ...result, command });
}

/** npm's global folder, the folder npm runs in, and the arguments of the install. */
type GlobalTarget = { folder: string; cwd: string; args: string[] };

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

/** Why the install is not run (a line to say), or npm's executable when it may be. */
async function refusalOf(
  { folder, cwd }: GlobalTarget,
  deps: SelfUpdateDeps,
  command: string,
): Promise<string | { executable: string }> {
  if (!deps.writable(folder)) return notWritable(folder, command);
  const executable = deps.findNpm();
  if (executable === null) return noNpm(command);
  if (!(await deps.ownsFolder(executable, folder, cwd))) return otherFolder(folder, command);
  return { executable };
}

/** Without a terminal (or with --json) --yes is needed: refused before anything is run, npm too. */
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
  { folder, cwd, args }: GlobalTarget,
  deps: SelfUpdateDeps,
  result: SelfUpdateResult & { command: string },
): Promise<SelfUpdateResult> {
  deps.log(`Running: ${[executable, ...args].join(' ')}`);
  const exitCode = await deps.exec(executable, args, cwd);
  const installed = deps.installedVersion(folder);
  if (exitCode !== 0) {
    deps.log(`\`${result.command}\` failed (exit ${exitCode}). ${foundLine(folder, installed)}`);
    return { ...result, installed, exitCode };
  }
  if (installed === result.latest) {
    deps.log(`Updated @foliwake/cli to ${installed} in ${folder}.`);
    return { ...result, installed, updated: true };
  }
  deps.log(`npm finished, but the update is not verified: ${foundLine(folder, installed)}`);
  return { ...result, installed, exitCode: 1 };
}

function foundLine(folder: string, installed: string | null): string {
  if (installed === null) return `No version of @foliwake/cli could be read in ${folder}.`;
  return `${folder} has @foliwake/cli ${installed}.`;
}

// The update notices of `foliwake` (bin.ts → main.ts): one stderr line at the end of a command when npm has a
// newer @foliwake/cli, and one for each server that the command sent a core operation (remote/remote-caller.ts) or a
// files API request (`foliwake asset`) to and that speaks another core API version than this CLI. Sign-in and
// sign-out requests do not count. The notices come from the answers kept in the settings folder (check-cache.ts).
// When a check has no attempt in the current day slot, a detached background process (check-worker.ts) asks again
// and keeps the new answer for later commands: the command never waits for the network, and shows nothing new.
// Never shown, and nothing asked, with `--json` or FOLIWAKE_CONTENT_TYPE=json, without a terminal on stdout and
// stderr, in CI (CI_VARIABLES), with FOLIWAKE_NO_UPDATE_CHECK=1 or with NO_UPDATE_NOTIFIER set.
import { spawn } from 'node:child_process';
import { writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { CORE_API } from '@foliwake/core-contract';

import { COMMAND, setting } from '../settings.js';
import { cliVersion } from '../version.js';
import { type CheckAnswer, type UpdateCheck, claimCheck, latestAnswer, shownValue } from './check-cache.js';
import { type CheckAttempt, checkArgs } from './check-run.js';
import { type InstallMethod, ownInstallMethod } from './install-method.js';
import { PACKAGE_NAME } from './npm-latest.js';
import { isUpdate } from './semver.js';
import { latestRun } from './update-plan.js';

/** `CI`, with any value (even empty), and the variables of CI services that do not always set it. */
export const CI_VARIABLES = [
  'CI',
  'CONTINUOUS_INTEGRATION',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'BUILDKITE',
  'CIRCLECI',
  'TRAVIS',
  'TF_BUILD',
  'JENKINS_URL',
  'TEAMCITY_VERSION',
  'CODEBUILD_BUILD_ID',
  'BITBUCKET_BUILD_NUMBER',
] as const;

/** No more lines than this are written at exit. */
const MAX_LINES = 8;

export interface NoticeSurroundings {
  /** The command line as oclif gets it (command words first: main.ts). */
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  stdoutIsTerminal: boolean;
  stderrIsTerminal: boolean;
}

/** The arguments before `--`: what comes after it is passed on, not read. */
function ownArguments(argv: readonly string[]): readonly string[] {
  const end = argv.indexOf('--');
  return end === -1 ? argv : argv.slice(0, end);
}

/** JSON output, as oclif decides it: `--json`, or FOLIWAKE_CONTENT_TYPE=json in any case. */
function jsonOutput(argv: readonly string[], env: NodeJS.ProcessEnv): boolean {
  if (ownArguments(argv).includes('--json')) return true;
  return setting('CONTENT_TYPE', env)?.toLowerCase() === 'json';
}

export const inCi = (env: NodeJS.ProcessEnv): boolean => CI_VARIABLES.some((name) => env[name] !== undefined);

/** Whether notices may be shown (and their checks made) for this command line. */
export function noticesAllowed({ argv, env, stdoutIsTerminal, stderrIsTerminal }: NoticeSurroundings): boolean {
  if (jsonOutput(argv, env)) return false;
  if (!stdoutIsTerminal || !stderrIsTerminal) return false;
  if (inCi(env)) return false;
  if (setting('NO_UPDATE_CHECK', env) === '1') return false;
  return env.NO_UPDATE_NOTIFIER === undefined;
}

/** `foliwake update` checks for itself; `line` has its command words first. */
export const isUpdateCommand = (line: readonly string[]): boolean => line[0] === 'update';

/** How to update, as the notice says it: `foliwake update`, or the one-off run with @latest. */
function updateHint(method: InstallMethod): string {
  if (method.kind === 'one-off') return `Run the latest: ${latestRun(method.runner)}`;
  return `Update: ${COMMAND} update`;
}

/** The npm notice, or null when `latest` is no update for `current`. */
export function npmNotice(latest: string | null, current: string, method: InstallMethod): string | null {
  if (latest === null || !isUpdate(latest, current)) return null;
  return `A new version of ${PACKAGE_NAME} is available: ${latest} (you have ${current}). ${updateHint(method)}`;
}

/** The server notice, or null when the server's core API is this CLI's (or not known). */
export function serverNotice(origin: string, serverApi: number | null, cliApi: number, current: string) {
  if (serverApi === null || serverApi === cliApi) return null;
  const versions = `${origin} speaks core API ${serverApi}, this CLI (${PACKAGE_NAME} ${current}) API ${cliApi}`;
  if (serverApi > cliApi) return `${versions}: update the CLI (\`${COMMAND} update\`).`;
  return `${versions}: update the server (\`${COMMAND} docker update\` for one in Docker on this computer).`;
}

export interface NoticeDeps {
  env: NodeJS.ProcessEnv;
  now: () => number;
  /** Starts the attempt of a check in the background; it does not wait for it. */
  launch(attempt: CheckAttempt): void;
  current: string;
  method: InstallMethod;
  cliApi: number;
}

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const numberOrNull = (value: unknown): number | null => (typeof value === 'number' ? value : null);

/** The notices of one command: the answers kept when it started (or met a server), checks launched when old. */
export class UpdateNotices {
  private readonly npm: CheckAnswer | null;
  private readonly servers = new Map<string, CheckAnswer | null>();

  constructor(private readonly deps: NoticeDeps) {
    this.npm = latestAnswer({ kind: 'npm' }, deps.now(), deps.env);
  }

  /** Asks npm again unless that was attempted in this day slot (by any command). */
  checkNpm(): void {
    this.claimAndLaunch({ kind: 'npm' });
  }

  /** A server the command sends a request to: its core API version is asked again once a day slot. */
  noteServer(origin: string): void {
    if (this.servers.has(origin)) return;
    const check: UpdateCheck = { kind: 'server', origin };
    this.servers.set(origin, latestAnswer(check, this.deps.now(), this.deps.env));
    this.claimAndLaunch(check);
  }

  /** The claim (check-cache.ts) makes sure that commands running at once launch a check only once. */
  private claimAndLaunch(check: UpdateCheck): void {
    const { now, env, launch } = this.deps;
    const slot = claimCheck(check, now, env);
    if (slot !== null) launch({ check, slot });
  }

  /** The lines to show at the end of the command, from the answers read before its checks. */
  lines(): string[] {
    const { current, method, cliApi, now } = this.deps;
    const at = now();
    const npm = npmNotice(stringOrNull(shownValue(this.npm, at)), current, method);
    const servers = [...this.servers].map(([origin, entry]) =>
      serverNotice(origin, numberOrNull(shownValue(entry, at)), cliApi, current),
    );
    return [npm, ...servers].filter((line): line is string => line !== null);
  }
}

const WORKER = fileURLToPath(new URL('./check-worker.js', import.meta.url));

/** check-worker.ts in a process of its own that outlives this one; a failure to start it says nothing. */
function launchWorker(attempt: CheckAttempt): void {
  try {
    const options = { detached: true, stdio: 'ignore', windowsHide: true } as const;
    const child = spawn(process.execPath, [WORKER, ...checkArgs(attempt)], options);
    child.on('error', () => {});
    child.unref();
  } catch {
    // No process could be started: no check this time.
  }
}

/** The notices of this process; null until main() starts them, and when they are not allowed. */
let active: UpdateNotices | null = null;

function surroundings(argv: readonly string[]): NoticeSurroundings {
  return {
    argv,
    env: process.env,
    stdoutIsTerminal: process.stdout.isTTY === true,
    stderrIsTerminal: process.stderr.isTTY === true,
  };
}

const ownDeps = (): NoticeDeps => ({
  env: process.env,
  now: Date.now,
  launch: launchWorker,
  current: cliVersion(),
  method: ownInstallMethod(),
  cliApi: CORE_API,
});

/**
 * Writes lines to stderr at once, as an `exit` handler must (it cannot wait for a stream). At most MAX_LINES;
 * a failed write ends the writing and changes nothing else (not the exit code).
 */
export function writeNow(lines: readonly string[], fd = 2): void {
  try {
    for (const line of lines.slice(0, MAX_LINES)) writeSync(fd, `${line}\n`);
  } catch {
    // A closed or full stderr: the notice is lost, the command's outcome is not.
  }
}

/** Shows the lines of `notices` when the process exits, also after an error that oclif ends with process.exit. */
export function showAtExit(lines: () => string[]): void {
  process.once('exit', () => {
    try {
      writeNow(lines());
    } catch {
      // Never let a notice change how the command ends.
    }
  });
}

/** Starts the notices of a command line; `line` is the one oclif runs (main.ts puts the command words first). */
export function startUpdateNotices(line: readonly string[]): void {
  if (isUpdateCommand(line) || !noticesAllowed(surroundings(line))) return;
  const notices = new UpdateNotices(ownDeps());
  active = notices;
  notices.checkNpm();
  showAtExit(() => notices.lines());
}

/** A server this command sends a request to (the request boundaries); nothing when the notices are off. */
export function noteServer(origin: string): void {
  active?.noteServer(origin);
}

/** `fetchImpl` that names `origin` to the notices as each request is sent (after it was built). */
export function notingFetch(origin: string, fetchImpl: typeof globalThis.fetch = globalThis.fetch) {
  const noting: typeof globalThis.fetch = (input, init) => {
    noteServer(origin);
    return fetchImpl(input, init);
  };
  return noting;
}

// The update notices of `foliwake` (bin.ts → main.ts): one stderr line at the end of a command when npm has a
// newer @foliwake/cli, and one when a server the command called speaks another core API version than this CLI.
// The notices come from what update-check.json keeps. When an answer there is a day old (or missing), a detached
// background process (check-worker.ts) asks again and keeps the new answer for later commands: the command never
// waits for the network. Never shown with `--json`, without a terminal on stdout and stderr, in CI, with
// FOLIWAKE_NO_UPDATE_CHECK=1 or with NO_UPDATE_NOTIFIER set; then nothing is asked either.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CORE_API } from '@foliwake/core-contract';

import { COMMAND, setting } from '../settings.js';
import { cliVersion } from '../version.js';
import { type CheckCache, isFresh, readCheckCache, updateCheckCache } from './check-cache.js';
import { type UpdateCheck, checkArgs } from './check-run.js';
import { type InstallMethod, ownInstallMethod } from './install-method.js';
import { PACKAGE_NAME } from './npm-latest.js';
import { isUpdate } from './semver.js';
import { latestRun } from './update-plan.js';

export interface NoticeSurroundings {
  /** The command line, as main() gets it. */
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

/** Whether notices may be shown (and their checks made) for this command line. */
export function noticesAllowed({ argv, env, stdoutIsTerminal, stderrIsTerminal }: NoticeSurroundings): boolean {
  if (ownArguments(argv).includes('--json')) return false;
  if (!stdoutIsTerminal || !stderrIsTerminal) return false;
  if (env.CI) return false;
  if (setting('NO_UPDATE_CHECK', env) === '1') return false;
  return env.NO_UPDATE_NOTIFIER === undefined;
}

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
  /** Starts a check in the background; it does not wait for it. */
  launch(check: UpdateCheck): void;
  current: string;
  method: InstallMethod;
  cliApi: number;
}

/** The notices of one command: the kept answers read at its start, checks launched when they are old. */
export class UpdateNotices {
  private readonly cache: CheckCache;
  private readonly servers = new Set<string>();

  constructor(private readonly deps: NoticeDeps) {
    this.cache = readCheckCache(deps.env);
  }

  /** Asks npm again unless that was done less than a day ago. */
  checkNpm(): void {
    const { now, env, launch } = this.deps;
    if (isFresh(this.cache.npm?.checkedAt, now())) return;
    // Noted first: the next commands do not start the same check while this one runs.
    const known = this.cache.npm?.latest ?? null;
    updateCheckCache((cache) => {
      cache.npm = { checkedAt: now(), latest: cache.npm?.latest ?? known };
    }, env);
    launch({ kind: 'npm' });
  }

  /** A server the command calls: its core API version is asked again unless that was done less than a day ago. */
  noteServer(origin: string): void {
    const { now, env, launch } = this.deps;
    if (this.servers.has(origin)) return;
    this.servers.add(origin);
    if (isFresh(this.cache.servers[origin]?.checkedAt, now())) return;
    const known = this.cache.servers[origin]?.api ?? null;
    updateCheckCache((cache) => {
      cache.servers[origin] = { checkedAt: now(), api: cache.servers[origin]?.api ?? known };
    }, env);
    launch({ kind: 'server', origin });
  }

  /** The lines to show at the end of the command, from the answers kept when it started. */
  lines(): string[] {
    const { current, method, cliApi } = this.deps;
    const npm = npmNotice(this.cache.npm?.latest ?? null, current, method);
    const servers = [...this.servers].map((origin) => {
      const api = this.cache.servers[origin]?.api ?? null;
      return serverNotice(origin, api, cliApi, current);
    });
    return [npm, ...servers].filter((line): line is string => line !== null);
  }
}

const WORKER = fileURLToPath(new URL('./check-worker.js', import.meta.url));

/** check-worker.ts in a process of its own that outlives this one; a failure to start it says nothing. */
function launchWorker(check: UpdateCheck): void {
  try {
    const options = { detached: true, stdio: 'ignore', windowsHide: true } as const;
    const child = spawn(process.execPath, [WORKER, ...checkArgs(check)], options);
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

function writeLines(lines: string[]): void {
  for (const line of lines) process.stderr.write(`${line}\n`);
}

/**
 * Starts the notices of this command line; they are shown when the process exits (also after an error, which
 * oclif ends with process.exit). `foliwake update` checks for itself.
 */
export function startUpdateNotices(argv: readonly string[]): void {
  if (argv[0] === 'update' || !noticesAllowed(surroundings(argv))) return;
  const notices = new UpdateNotices(ownDeps());
  active = notices;
  notices.checkNpm();
  process.once('exit', () => writeLines(notices.lines()));
}

/** A server this command calls (remote/session.ts, asset-command.ts); nothing when the notices are off. */
export function noteServer(origin: string): void {
  active?.noteServer(origin);
}

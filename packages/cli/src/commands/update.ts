// `foliwake update`: update this CLI to the latest @foliwake/cli on npm (update/self-update.ts). A Foliwake
// server in Docker is updated with `foliwake docker update`.
import { type SpawnOptions, spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { Command, Flags } from '@oclif/core';

import { localRuntime } from '../local-runtime.js';
import { COMMAND } from '../settings.js';
import { getText } from '../update/http-get.js';
import { type Manager, ownInstallMethod, slashed } from '../update/install-method.js';
import { PACKAGE_NAME, npmLatest } from '../update/npm-latest.js';
import { findExecutable, launchOf } from '../update/package-manager.js';
import { type SelfUpdateDeps, SelfUpdateRefused, selfUpdate } from '../update/self-update.js';
import { cliVersion } from '../version.js';

/** The registry answers in well under a second; this is for slow networks, not for the notices. */
const REGISTRY_TIMEOUT_MS = 10_000;

/** A package manager naming its global folder takes well under this. */
const FOLDER_QUERY_TIMEOUT_MS = 30_000;

const IN_ENGINE =
  "This foliwake is the Foliwake engine's: it pins its own @foliwake/cli. Update the engine instead " +
  `(a server in Docker: \`${COMMAND} docker update\`).`;

/** How each manager names its global node_modules (Yarn: the folder above it). Bun has no such command. */
const FOLDER_QUERY: Record<Manager, { args: string[]; below: string } | null> = {
  npm: { args: ['root', '--global'], below: '' },
  pnpm: { args: ['root', '--global'], below: '' },
  yarn: { args: ['global', 'dir'], below: 'node_modules' },
  bun: null,
};

function isWritable(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const sameFolder = (a: string, b: string): boolean => {
  const key = (folder: string) => slashed(realOrSame(folder));
  return process.platform === 'win32' ? key(a).toLowerCase() === key(b).toLowerCase() : key(a) === key(b);
};

function realOrSame(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/** The manager's output on stdout, or null when it fails, cannot be started or takes too long. */
function captured(executable: string, args: string[]): Promise<string | null> {
  const launch = launchOf(executable, args, process.platform);
  if (launch === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    const options: SpawnOptions = {
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: launch.shell,
      timeout: FOLDER_QUERY_TIMEOUT_MS,
    };
    const child = spawn(launch.program, launch.args, options);
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 ? output.trim() : null));
  });
}

/** Whether the manager names `folder` as its global node_modules; Bun's comes from BUN_INSTALL only. */
async function ownsFolder(executable: string, manager: Manager, folder: string): Promise<boolean> {
  const query = FOLDER_QUERY[manager];
  if (query === null) return true;
  const output = await captured(executable, query.args);
  if (!output) return false;
  return sameFolder(path.join(output.split(/\r?\n/).at(-1) ?? '', query.below), folder);
}

/** The package manager in this terminal (its output on stderr with --json); 127 when it cannot be started. */
function execInherited(executable: string, args: string[], json: boolean): Promise<number> {
  const launch = launchOf(executable, args, process.platform);
  if (launch === null) return Promise.resolve(127);
  const stdio: [number, number, number] = json ? [0, 2, 2] : [0, 1, 2];
  return new Promise((resolve) => {
    const child = spawn(launch.program, launch.args, { stdio, shell: launch.shell });
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** The version in `<folder>/@foliwake/cli/package.json` now (the cached `cliVersion` is the one that started). */
function installedVersion(folder: string): string | null {
  try {
    const file = path.join(folder, PACKAGE_NAME, 'package.json');
    const { version } = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

async function askInTerminal(question: string): Promise<boolean> {
  const { confirm, isCancel } = await import('@clack/prompts');
  const answer = await confirm({ message: question, initialValue: true });
  return !isCancel(answer) && answer === true;
}

const isTerminal = (): boolean => process.stdin.isTTY === true && process.stdout.isTTY === true;

const findManager = (manager: Manager): string | null =>
  findExecutable(manager, { env: process.env, platform: process.platform, execPath: process.execPath, isFile });

export default class Update extends Command {
  static description = [
    `Update this CLI to the latest @foliwake/cli on npm (a server in Docker: \`${COMMAND} docker update\`)`,
    'A global install is updated with the package manager that made it (npm, pnpm, Yarn or Bun), never with ' +
      'sudo. A project dependency, an npx run or another install gets the command to run instead.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> update',
    '<%= config.bin %> update --check',
    '<%= config.bin %> update --yes --json',
  ];

  static enableJsonFlag = true;

  static flags = {
    check: Flags.boolean({ description: 'only say the installed and latest versions and the command it would run' }),
    yes: Flags.boolean({ description: 'run the update without being asked (needed without a terminal)' }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(Update);
    if (localRuntime()) this.error(IN_ENGINE, { exit: 1 });
    const json = this.jsonEnabled();
    const request = { check: flags.check, yes: flags.yes, json };
    try {
      const { exitCode, ...result } = await selfUpdate(request, this.deps(json));
      process.exitCode = exitCode;
      return result;
    } catch (error) {
      if (error instanceof SelfUpdateRefused) this.refuse(error);
      throw error;
    }
  }

  /**
   * Ends the command with the refusal's exit code. oclif's catch keeps a process.exitCode already set (with
   * --json it reads no other), so it is set before the error is thrown.
   */
  private refuse(refusal: SelfUpdateRefused): never {
    process.exitCode = refusal.exitCode;
    this.error(refusal.message, { exit: refusal.exitCode });
  }

  /** The surroundings of the update; replaced in tests by a subclass. */
  protected deps(json: boolean): SelfUpdateDeps {
    return {
      current: cliVersion(),
      method: ownInstallMethod(),
      latest: () => npmLatest(getText, REGISTRY_TIMEOUT_MS),
      writable: isWritable,
      findManager,
      ownsFolder,
      confirm: isTerminal() && !json ? askInTerminal : null,
      exec: (executable, args) => execInherited(executable, args, json),
      installedVersion,
      // With --json stdout holds the answer only.
      log: (line) => (json ? process.stderr.write(`${line}\n`) : this.log(line)),
    };
  }
}

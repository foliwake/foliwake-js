// `foliwake update`: update this CLI to the latest @foliwake/cli on npm (update/self-update.ts). A Foliwake
// server in Docker is updated with `foliwake docker update`.
import { accessSync, constants, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { Command, Flags } from '@oclif/core';

import { localRuntime } from '../local-runtime.js';
import { COMMAND } from '../settings.js';
import { getText } from '../update/http-get.js';
import { ownInstallMethod, slashed } from '../update/install-method.js';
import { PACKAGE_NAME, npmLatest } from '../update/npm-latest.js';
import { findNpm, isExecutableFile, npmGlobalRoot, runNpm } from '../update/package-manager.js';
import { type SelfUpdateDeps, SelfUpdateRefused, selfUpdate } from '../update/self-update.js';
import { cliVersion } from '../version.js';

/** The registry answers in well under a second; this is for slow networks, not for the notices. */
const REGISTRY_TIMEOUT_MS = 10_000;

const IN_ENGINE =
  "This foliwake is the Foliwake engine's: it pins its own @foliwake/cli. Update the engine instead " +
  `(a server in Docker: \`${COMMAND} docker update\`).`;

function isWritable(folder: string): boolean {
  try {
    accessSync(folder, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function realOrSame(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

const sameFolder = (a: string, b: string): boolean => slashed(realOrSame(a)) === slashed(realOrSame(b));

/** Whether npm, run in `cwd`, names `folder` as its global node_modules. */
async function ownsFolder(executable: string, folder: string, cwd: string): Promise<boolean> {
  const root = await npmGlobalRoot(executable, cwd);
  return root !== null && root !== '' && sameFolder(root, folder);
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

const ownNpm = (): string | null =>
  findNpm({ env: process.env, execPath: process.execPath, isExecutable: isExecutableFile });

export default class Update extends Command {
  static description = [
    `Update this CLI to the latest @foliwake/cli on npm (a server in Docker: \`${COMMAND} docker update\`)`,
    'On macOS and Linux a global npm install of this CLI is updated with npm, never with sudo. Other installs ' +
      '(pnpm, Yarn, Bun, a project dependency, an npx run, other systems) get the command to run instead.',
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
      platform: process.platform,
      latest: () => npmLatest(getText, REGISTRY_TIMEOUT_MS),
      writable: isWritable,
      findNpm: ownNpm,
      ownsFolder,
      confirm: isTerminal() && !json ? askInTerminal : null,
      exec: (executable, args, cwd) => runNpm(executable, args, cwd, json),
      installedVersion,
      // With --json stdout holds the answer only.
      log: (line) => (json ? process.stderr.write(`${line}\n`) : this.log(line)),
    };
  }
}

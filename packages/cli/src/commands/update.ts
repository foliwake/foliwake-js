// `foliwake update`: update this CLI to the latest @foliwake/cli on npm (update/self-update.ts). A Foliwake
// server in Docker is updated with `foliwake docker update`.
import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import path from 'node:path';

import { Command, Flags } from '@oclif/core';

import { localRuntime } from '../local-runtime.js';
import { COMMAND } from '../settings.js';
import { getText } from '../update/http-get.js';
import { ownInstallMethod, ownPackageDir } from '../update/install-method.js';
import { npmLatest } from '../update/npm-latest.js';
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

/** The package manager in this terminal (its output on stderr with --json); 127 when it cannot be started. */
function execInherited([program, ...args]: string[], json: boolean): Promise<number> {
  const stdio: [number, number, number] = json ? [0, 2, 2] : [0, 1, 2];
  return new Promise((resolve) => {
    // On Windows npm, pnpm and yarn are .cmd files, which only a shell starts.
    const child = spawn(program, args, { stdio, shell: process.platform === 'win32' });
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** The version in this package's package.json now (the cached `cliVersion` is the one that started). */
function installedVersion(): string | null {
  try {
    const file = path.join(ownPackageDir(), 'package.json');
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
      if (error instanceof SelfUpdateRefused) this.error(error.message, { exit: error.exitCode });
      throw error;
    }
  }

  private deps(json: boolean): SelfUpdateDeps {
    return {
      current: cliVersion(),
      method: ownInstallMethod(),
      latest: () => npmLatest(getText, REGISTRY_TIMEOUT_MS),
      writable: isWritable,
      confirm: isTerminal() && !json ? askInTerminal : null,
      exec: (command) => execInherited(command, json),
      installedVersion,
      // With --json stdout holds the answer only.
      log: (line) => (json ? process.stderr.write(`${line}\n`) : this.log(line)),
    };
  }
}

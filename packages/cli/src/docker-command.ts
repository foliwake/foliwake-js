// Base class of `foliwake docker …` (src/docker/): builds the context from this process (the real
// docker CLI, stdin/stdout, the environment), checks the engine and Compose first, and maps the
// errors to exit codes: a refusal 2, a Docker failure 1, a cancelled question 130.
// The commands drive this computer's own `docker` and `docker compose`; they need no engine checkout.
import { Errors, Flags } from '@oclif/core';

import { CliCommand } from './cli-command.js';
import type { DockerContext } from './docker/context.js';
import type { ChooseOptions, Instance } from './docker/instance.js';

export abstract class DockerCommand extends CliCommand {
  static baseFlags = {
    interactive: Flags.boolean({
      allowNo: true,
      description: 'ask for missing values (default: only when stdin and stdout are a terminal)',
      helpGroup: 'GLOBAL',
    }),
  };

  /** The context of this run; the engine is checked (exit 2 when it does not answer or Compose is too old). */
  protected async dockerContext(interactive: boolean | undefined): Promise<DockerContext> {
    const { processDockerContext } = await import('./docker/process-context.js');
    const { checkEngine } = await import('./docker/engine.js');
    const ctx = processDockerContext(interactive);
    await checkEngine(ctx);
    return ctx;
  }

  /** The same for what works with encrypted copies: where these are not possible, Docker is not even asked. */
  protected async remoteContext(interactive: boolean | undefined): Promise<DockerContext> {
    const { checkPlatform } = await import('./docker/remote/backup-env.js');
    checkPlatform();
    return this.dockerContext(interactive);
  }

  /** The named instance, the only one, or the one chosen in a terminal. */
  protected async instance(
    ctx: DockerContext,
    name: string | undefined,
    options: ChooseOptions = {},
  ): Promise<Instance> {
    const { chooseInstance } = await import('./docker/instance.js');
    return chooseInstance(ctx, name, options);
  }

  /** `work` on that instance while no other command of this computer changes it (docker/instance-lock.ts). */
  protected async withInstance<T>(
    ctx: DockerContext,
    name: string | undefined,
    command: string,
    options: ChooseOptions,
    work: (instance: Instance) => Promise<T>,
  ): Promise<T> {
    const { onLockedInstance } = await import('./docker/instance-lock.js');
    return onLockedInstance(ctx, name, command, options, work);
  }

  protected async catch(error: Error & { exitCode?: number }): Promise<unknown> {
    if (error instanceof Errors.CLIError || error instanceof Errors.ExitError) return super.catch(error);
    const { dockerExit } = await import('./docker/process-context.js');
    const exit = dockerExit(error);
    if (!exit) throw error;
    this.logToStderr(exit.message);
    return this.exit(exit.code);
  }
}

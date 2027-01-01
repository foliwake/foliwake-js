import { Command, Errors } from '@oclif/core';

/** oclif reads oclif.exit when it prints a thrown error, but only exitCode when it prints JSON. */
export abstract class CliCommand extends Command {
  /** Parse errors carry the whole command configuration, including local paths and the original arguments. */
  protected toErrorJson(error: unknown): unknown {
    if (!(error instanceof Errors.CLIError) || !('parse' in error)) return super.toErrorJson(error);
    const { name, message, code, oclif, suggestions } = error;
    return { error: { name, message, code, oclif, suggestions } };
  }

  protected async catch(error: Error & { exitCode?: number }): Promise<unknown> {
    if (error instanceof Errors.CLIError && typeof error.oclif.exit === 'number') {
      process.exitCode = error.oclif.exit;
    }
    return super.catch(error);
  }
}

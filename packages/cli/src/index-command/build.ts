// The engine's build for `foliwake index build`. A build that fails notes which format it read, for the advice that
// follows the refusal (messages.ts).
import { buildIndexFile as engineBuild, type BuildOptions } from '../tabular/index-build.js';
import { type InputFormat, inputSpec } from '../tabular/input-rows.js';
import { noteFormat } from './messages.js';

/**
 * The format of the input that the refusal names. One that names rows is about all inputs: a single CSV file among them
 * has a header line that is not counted.
 */
function formatOf({ inputs, format }: BuildOptions, error: unknown): InputFormat {
  const { message } = error as Error;
  const named = inputs.filter((input) => message.startsWith(`${input}: `));
  const about = named.length > 0 ? named : inputs;
  return about.some((input) => inputSpec(input, format).format === 'csv') ? 'csv' : 'jsonl';
}

export async function buildIndexFile(options: BuildOptions) {
  try {
    return await engineBuild(options);
  } catch (error) {
    if (hasKnownFormat(options)) noteFormat(error, formatOf(options, error));
    throw error;
  }
}

/** Whether every input has a format; one without is what the build refused. */
function hasKnownFormat({ inputs, format }: BuildOptions): boolean {
  try {
    inputs.forEach((input) => inputSpec(input, format));
    return true;
  } catch {
    return false;
  }
}

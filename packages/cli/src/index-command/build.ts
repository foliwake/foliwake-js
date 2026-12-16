// The engine's build for `foliwake index build`. A build that fails notes which format it read, for the advice that
// follows the refusal (messages.ts).
import { buildIndexFile as engineBuild, type BuildOptions } from '../tabular/index-build.js';
import { type InputFormat, inputSpec } from '../tabular/input-rows.js';
import { noteFormat } from './messages.js';

/** The format of the input that the refusal names, else the one that all inputs have. */
function formatOf({ inputs, format }: BuildOptions, error: unknown): InputFormat | 'mixed' {
  const { message } = error as Error;
  const named = inputs.filter((input) => message.startsWith(`${input}: `));
  const about = named.length > 0 ? named : inputs;
  const [first, ...others] = new Set(about.map((input) => inputSpec(input, format).format));
  return first === undefined || others.length > 0 ? 'mixed' : first;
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

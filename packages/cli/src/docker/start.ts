// `docker compose up` of an instance from its files, as a named step: `install`, `update` and `configure`. The images
// are on the engine by then (images.ts), so it downloads nothing in silence.
import { type DockerContext, DockerFailure } from './context.js';
import { translatePortError } from './lifecycle.js';
import { failureText } from './runner.js';
import { composeArgs, composeEnv } from './settings-files.js';
import { step } from './step.js';

const UP = ['up', '-d', '--wait', '--wait-timeout', '180'];

export interface StartOptions {
  /** More arguments of `up`. */
  args?: readonly string[];
  /** What to do about a start that failed or was stopped, besides reading the log. */
  hint?: string;
}

/** Creates and starts the containers, and waits until they are healthy. */
export async function startInstance(
  ctx: DockerContext,
  name: string,
  { args = [], hint }: StartOptions = {},
): Promise<void> {
  const words = { doing: `Starting ${name} until it is healthy`, done: `Started ${name}, healthy`, stopped: hint };
  await step(ctx, words, async () => {
    const up = await ctx.docker.run(composeArgs(ctx.env, name, [...UP, ...args]), { env: composeEnv(ctx.env) });
    if (up.code === 0) return;
    const reason = translatePortError(failureText(up), name);
    const log = `See \`foliwake docker logs ${name}\`${hint ? `; ${hint}` : '.'}`;
    throw new DockerFailure(`${name} did not start: ${reason}\n${log}`);
  });
}

// `docker compose up` of an instance from its files, as a named step: `install`, `update` and `configure`. The images
// are on the engine by then (images.ts), so it downloads nothing in silence.
import { type DockerContext, DockerFailure } from './context.js';
import { translatePortError } from './lifecycle.js';
import { failureText } from './runner.js';
import { composeArgs, composeEnv } from './settings-files.js';
import { type StepWords, step } from './step.js';

/** Every Compose from MIN_COMPOSE (engine.ts) on has `up --pull never`: a missing image fails the start. */
const UP = ['up', '-d', '--wait', '--wait-timeout', '180', '--pull', 'never'];

export interface StartOptions {
  /** More arguments of `up`. */
  args?: readonly string[];
  /** What to do about a start that failed or was stopped, besides reading the log. */
  hint?: string;
  /** What the step is called (default: a start). */
  words?: Pick<StepWords, 'doing' | 'done'>;
}

const starting = (name: string) => ({
  doing: `Starting ${name} until it is healthy`,
  done: `Started ${name}, healthy`,
});

/** Creates and starts the containers, and waits until they are healthy. */
export async function startInstance(
  ctx: DockerContext,
  name: string,
  { args = [], hint, words = starting(name) }: StartOptions = {},
): Promise<void> {
  await step(ctx, { ...words, stopped: hint }, async (signal) => {
    const call = { env: composeEnv(ctx.env), signal };
    const up = await ctx.docker.run(composeArgs(ctx.env, name, [...UP, ...args]), call);
    if (up.code === 0) return;
    const reason = translatePortError(failureText(up), name);
    const log = `See \`foliwake docker logs ${name}\`.${hint ? ` ${hint}` : ''}`;
    throw new DockerFailure(`${name} did not start: ${reason}\n${log}`);
  });
}

// What the two steps of slices rest on (slice-steps.ts). It is asked of what runs and never assumed from the settings:
// whether an engine image can write rules for slices, and whether the instance's Varnish runs such rules. And the one
// thing to do between the two: to remove the rules of an earlier activation.
import { type DockerContext, DockerFailure } from './context.js';
import type { Instance } from './instance.js';
import { composeEnv } from './settings-files.js';
import { RULES_DIR, SLICE_RULES, SLICE_STORAGE } from './slice-storage.js';

/**
 * Settings that every engine refuses, so no server starts. One that knows the storage for slices names its setting;
 * an older one names the offer, or gets as far as the storage of sites, which is no address.
 */
const REFUSED_SETTINGS = {
  FOLIWAKE_SLICES: '16k',
  FOLIWAKE_CACHE_VCL_OUTPUT: '/nowhere',
  FOLIWAKE_STORAGE_ENDPOINT: 'nowhere',
};
/** The exit code of an engine that refuses its settings. */
const REFUSED = 2;
const NAMES_SLICE_STORAGE = /\bFOLIWAKE_CACHE_SLICE_STORAGE\b/;
const NAMES_OLDER_REFUSAL = /\bFOLIWAKE_(?:SLICES|STORAGE_ENDPOINT)\b/;

/** Whether the engine in `image` can keep slices in a storage of their own; a failure when that cannot be told. */
export async function imageKnowsSlices(ctx: DockerContext, image: string): Promise<boolean> {
  const settings = Object.entries(REFUSED_SETTINGS).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const asked = await ctx.docker.run(['run', '--rm', '--network', 'none', ...settings, image, 'server']);
  if (asked.code === REFUSED && NAMES_SLICE_STORAGE.test(asked.stderr)) return true;
  if (asked.code === REFUSED && NAMES_OLDER_REFUSAL.test(asked.stderr)) return false;
  throw new DockerFailure(
    `It cannot be told whether the engine image ${image} knows slices of large files: a container of it ended with ` +
      `code ${asked.code} and no answer. Nothing was changed.`,
  );
}

/** A container of the instance was started with the settings for slices: it writes or reads their rules. */
const usesSliceRules = (instance: Instance): boolean =>
  instance.containers.some((container) => container.env.sliceStorage !== null);

/**
 * Before a Varnish with a storage for slices is started for the first time: removes the rules an earlier one left in
 * the shared volume. It would start with them at once instead of waiting for those of this server. What counts is the
 * containers, not the settings: after an interrupted command the containers may still use the rules, and one that
 * Compose then leaves as it is would never write them again.
 */
export async function removeOldSliceRules(ctx: DockerContext, instance: Instance, image: string): Promise<void> {
  if (usesSliceRules(instance)) return;
  const volume = `${instance.name}_vcl`;
  // `docker run` would make a volume that is not there, and Compose would then not take it for its own.
  if (!instance.volumes.some(({ name }) => name === volume)) return;
  const container = ['--rm', '--network', 'none', '-v', `${volume}:${RULES_DIR}`, '--entrypoint', 'rm'];
  const removed = await ctx.docker.run(['run', ...container, image, '-f', `${RULES_DIR}/${SLICE_RULES}`]);
  if (removed.code === 0) return;
  throw new DockerFailure(
    `The old rules for slices in the volume ${volume} could not be removed: a container of ${image} ended with code ` +
      `${removed.code}. Nothing was changed.`,
  );
}

// No file has this hash. The rules mark every answer to an address of this form, a 404 too, for any host name.
const NO_SLICE = `http://varnish:80/media/${'0'.repeat(64)}.fwix/slice/16k/0.bin`;

// Runs in the server's container: the Docker engine may be on another computer, whose ports this one does not reach.
const ASK_VARNISH = `
fetch(${JSON.stringify(NO_SLICE)}, { signal: AbortSignal.timeout(5000) }).then(
  (answer) => ({ mark: answer.headers.get('x-cache-slices') }),
  (error) => ({ refused: String(error.cause?.code ?? error.name) }),
).then((answer) => console.log(JSON.stringify(answer)));
`;

/** What Varnish answered: the mark of its rules (null: none), or a word for why it did not answer. */
type VarnishAnswer = { mark: string | null } | { refused: string };

/** The name of a network or timeout error, such as ECONNREFUSED. */
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** The answer in what the container printed. Anything unexpected is dropped: it may hold settings of the server. */
function parsedAnswer(stdout: string): VarnishAnswer {
  let answer: { mark?: unknown; refused?: unknown };
  try {
    answer = (JSON.parse(stdout) ?? {}) as typeof answer;
  } catch {
    return { refused: 'no readable answer' };
  }
  if (typeof answer.refused === 'string' && ERROR_NAME.test(answer.refused)) return { refused: answer.refused };
  if (typeof answer.mark === 'string' || answer.mark === null) return { mark: answer.mark };
  return { refused: 'no readable answer' };
}

async function askVarnish(ctx: DockerContext, name: string): Promise<VarnishAnswer> {
  const exec = ['compose', '-p', name, 'exec', '-T', 'foliwake', 'node', '-e', ASK_VARNISH];
  const asked = await ctx.docker.run(exec, { env: composeEnv(ctx.env) });
  if (asked.code !== 0) return { refused: `the server's container could not ask it, code ${asked.code}` };
  return parsedAnswer(asked.stdout);
}

/**
 * Why the instance's Varnish does not keep slices apart now, or null when it does. The mark is the name of the storage
 * in which the running rules keep slices. It proves that this storage exists and that pages are kept out of it. It does
 * not prove that the rules are the last the server wrote: when Varnish refuses new rules, the ones before go on, with
 * the same mark.
 */
export async function sliceRulesProblem(ctx: DockerContext, name: string): Promise<string | null> {
  const answer = await askVarnish(ctx, name);
  if ('refused' in answer) return `Varnish does not answer (${answer.refused})`;
  if (answer.mark === null) return 'Varnish answers, but not with the rules for slices';
  return answer.mark === SLICE_STORAGE ? null : 'Varnish runs rules for another storage';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The same, asked until it is so or `timeoutMs` has passed: the server writes the rules when it starts. */
export async function waitForSliceRules(ctx: DockerContext, name: string, timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const problem = await sliceRulesProblem(ctx, name);
    if (problem === null || Date.now() >= deadline) return problem;
    await sleep(Math.min(1000, timeoutMs));
  }
}

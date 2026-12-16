// What the two steps of slices rest on (slice-steps.ts). It is asked of what runs and never assumed from the settings:
// whether an engine image can write rules for slices, and whether the instance's Varnish runs such rules. And the one
// thing to do between the two: to remove the rules of an earlier activation.
import { type DockerContext, DockerFailure } from './context.js';
import type { Instance } from './instance.js';
import { failureText } from './runner.js';
import { composeEnv } from './settings-files.js';
import { RULES_DIR, SLICE_RULES, SLICE_STORAGE } from './slice-storage.js';

/**
 * Settings that every engine refuses, so no server starts. One that knows the storage for slices names its setting;
 * an older one gets as far as the storage of sites, which is no address.
 */
const REFUSED_SETTINGS = {
  FOLIWAKE_SLICES: '16k',
  FOLIWAKE_CACHE_VCL_OUTPUT: '/nowhere',
  FOLIWAKE_STORAGE_ENDPOINT: 'nowhere',
};
const KNOWS_STORAGE = /FOLIWAKE_CACHE_SLICE_STORAGE/;
/** `docker run` ends with this code when it could not start the container at all. */
const NOT_RUN = 125;

/** Whether the engine in `image` can keep slices in a storage of their own: it is asked in a throwaway container. */
export async function imageKnowsSlices(ctx: DockerContext, image: string): Promise<boolean> {
  const settings = Object.entries(REFUSED_SETTINGS).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
  const asked = await ctx.docker.run(['run', '--rm', '--network', 'none', ...settings, image, 'server']);
  if (asked.code === NOT_RUN) {
    throw new DockerFailure(`Could not ask ${image} whether it knows slices: ${failureText(asked)}`);
  }
  return KNOWS_STORAGE.test(asked.stderr);
}

/**
 * Before a Varnish with a storage for slices is started for the first time: removes the rules an earlier one left in
 * the shared volume. It would start with them at once instead of waiting for those of this server.
 */
export async function removeOldSliceRules(ctx: DockerContext, instance: Instance, image: string): Promise<void> {
  const volume = `${instance.name}_vcl`;
  // `docker run` would make a volume that is not there, and Compose would then not take it for its own.
  if (!instance.volumes.some(({ name }) => name === volume)) return;
  const container = ['--rm', '--network', 'none', '-v', `${volume}:${RULES_DIR}`, '--entrypoint', 'rm'];
  const removed = await ctx.docker.run(['run', ...container, image, '-f', `${RULES_DIR}/${SLICE_RULES}`]);
  if (removed.code === 0) return;
  throw new DockerFailure(
    `The old rules for slices in the volume ${volume} could not be removed: ${failureText(removed)}. ` +
      'Nothing was changed.',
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

/** What Varnish answered: the mark of its rules (null: none), or why it did not answer. */
type VarnishAnswer = { mark: string | null } | { refused: string };

/**
 * The mark names the storage in which the running rules keep slices, possibly among other words. It proves that this
 * storage exists and that pages are kept out of it. It does not prove that the rules are the last the server wrote:
 * when Varnish refuses new rules, the ones before go on, with the same mark.
 */
const namesStorage = (mark: string): boolean => mark.split(/[\s;,=]+/).includes(SLICE_STORAGE);

async function askVarnish(ctx: DockerContext, name: string): Promise<VarnishAnswer> {
  const exec = ['compose', '-p', name, 'exec', '-T', 'foliwake', 'node', '-e', ASK_VARNISH];
  const asked = await ctx.docker.run(exec, { env: composeEnv(ctx.env) });
  if (asked.code !== 0) return { refused: failureText(asked) };
  try {
    return JSON.parse(asked.stdout) as VarnishAnswer;
  } catch {
    return { refused: 'its answer could not be read' };
  }
}

/** Why the instance's Varnish does not keep slices apart now, or null when it does. */
export async function sliceRulesProblem(ctx: DockerContext, name: string): Promise<string | null> {
  const answer = await askVarnish(ctx, name);
  if ('refused' in answer) return `Varnish does not answer (${answer.refused})`;
  if (answer.mark === null) return 'Varnish answers, but not with the rules for slices';
  if (namesStorage(answer.mark)) return null;
  return `Varnish runs rules for another storage (${JSON.stringify(answer.mark)})`;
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

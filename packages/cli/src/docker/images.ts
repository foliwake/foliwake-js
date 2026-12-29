// Every download of an image for a `docker` command, `dev` and `page check`: a named step (step.ts) with docker's own
// progress in a terminal, so that no later `docker create`, `run` or `compose up` downloads in silence.
//
// It is `docker pull`, not `docker compose pull`: it draws the same progress whatever the version of Compose is, and
// writes it to stdout but the reason of a failure to stderr, so the reason can be read while the progress is shown.
import YAML from 'yaml';

import { type DockerContext, DockerFailure } from './context.js';
import { type DockerResult, failureText } from './runner.js';
import { composeEnv } from './settings-files.js';
import { type Platform, isPlatform } from './platform.js';
import { isTerminal, step } from './step.js';

/** When to pull: `always` (the default; a failed pull fails) or `missing` (only when the engine lacks the image). */
export type PullPolicy = 'always' | 'missing';

/** The images of the services beside the server in a compose.yaml (Varnish, Jaeger), each pinned by its digest. */
export function extraImages(compose: string): string[] {
  const { services } = YAML.parse(compose, { merge: true }) as { services: Record<string, { image: string }> };
  const extras = Object.entries(services).filter(([name]) => name !== 'foliwake');
  return extras.map(([, { image }]) => image);
}

interface InspectedImage {
  Id: string;
  RepoDigests?: string[];
  Os: string;
  Architecture: string;
  Variant?: string;
}

/** An image on the engine. */
export interface ImageFacts {
  /** The id to name it by. An engine that keeps an image for several platforms has one id for them all. */
  id: string;
  /** The image in its registry (`name@sha256:…`), or null for a local build. */
  digest: string | null;
  platform: Platform;
}

async function inspect(ctx: DockerContext, args: readonly string[]): Promise<InspectedImage | null> {
  const result = await ctx.docker.run(['image', 'inspect', '--format', 'json', ...args]);
  if (result.code !== 0) return null;
  const [image] = JSON.parse(result.stdout) as InspectedImage[];
  return image ?? null;
}

const platformOf = (image: InspectedImage): Platform => [image.Os, image.Architecture, image.Variant ?? ''];

/**
 * The image as the engine has it for `platform` (`''`: the one it takes when none is asked for); null when it lacks
 * that. An id is taken as it is where the engine has nothing else for the platform: no registry has it.
 */
export async function imageFacts(ctx: DockerContext, image: string, platform: string): Promise<ImageFacts | null> {
  const found = await inspect(ctx, [image]);
  if (found === null) return null;
  const facts = { id: found.Id, digest: found.RepoDigests?.[0] ?? null, platform: platformOf(found) };
  if (platform === '' || isPlatform(platform, facts.platform)) return facts;
  // Only the platform is taken from this answer: its id is no name that `docker create` finds the image by. An older
  // docker does not know the flag, and keeps an image for one platform.
  const other = await inspect(ctx, ['--platform', platform, image]);
  if (other !== null) return { ...facts, platform: platformOf(other) };
  return image.startsWith('sha256:') ? facts : null;
}

/** `docker pull`, ended by `signal`. */
function pull(ctx: DockerContext, image: string, platform: string, signal: AbortSignal): Promise<DockerResult> {
  const what = [...(platform ? ['--platform', platform] : []), image];
  const call = { env: composeEnv(ctx.env), signal };
  if (isTerminal(ctx)) return ctx.docker.shown(['pull', ...what], call);
  return ctx.docker.run(['pull', '--quiet', ...what], call);
}

function signInHint(image: string, { stderr }: DockerResult): string {
  const isDenied = /denied|unauthorized|authentication required/i.test(stderr);
  if (!isDenied || !image.startsWith('ghcr.io/')) return '';
  return (
    ' The image is private: sign in to the registry once with `docker login ghcr.io -u <GitHub user>` ' +
    '(a token with read:packages), then try again.'
  );
}

/** `varnish:9.0.4` of `varnish:9.0.4@sha256:…`: the tag says enough for a person. */
const nameOf = (image: string): string => image.replace(/(:[^/:@]+)@sha256:[0-9a-f]+$/, '$1');

/** Downloads `image` as a step; `hint` follows the reason of a failure. */
async function download(ctx: DockerContext, image: string, platform: string, hint = ''): Promise<void> {
  const name = platform ? `${nameOf(image)} (${platform})` : nameOf(image);
  const words = { doing: `Downloading ${name}`, done: `Downloaded ${name}`, isDrawnByDocker: true };
  await step(ctx, words, async (signal) => {
    const pulled = await pull(ctx, image, platform, signal);
    if (pulled.code === 0) return;
    const reason = failureText(pulled);
    throw new DockerFailure(`Could not pull ${image}: ${reason}${signInHint(image, pulled)}${hint}`);
  });
}

/** The platform of a container that `docker run` or `docker create` makes, not Compose. */
export const ownPlatform = ({ env }: DockerContext): string => env.DOCKER_DEFAULT_PLATFORM ?? '';

/** Downloads those of `images` that are not on the engine for `platform`. */
export async function downloadMissing(
  ctx: DockerContext,
  images: readonly string[],
  platform: string = ownPlatform(ctx),
): Promise<void> {
  for (const image of images) if (!(await imageFacts(ctx, image, platform))) await download(ctx, image, platform);
}

/**
 * The server image for the platform Compose starts it on. A failed pull always fails the command (an expired registry
 * sign-in must not pass for "up to date"); an image already on the engine is used without pulling only with the
 * `missing` policy, chosen explicitly (`install --pull missing`).
 */
export async function pullImage(
  ctx: DockerContext,
  image: string,
  platform: string,
  policy: PullPolicy = 'always',
): Promise<void> {
  if (policy === 'always') {
    const hint = ' An image built on this engine is used with `install --pull missing`.';
    return download(ctx, image, platform, hint);
  }
  if (!(await imageFacts(ctx, image, platform))) return download(ctx, image, platform);
  ctx.err(`Using ${image} as it is on this engine (--pull missing).`);
}

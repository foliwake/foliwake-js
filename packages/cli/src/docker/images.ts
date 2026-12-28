// Every download of an image for a `docker` command, `dev` and `page check`: a named step (step.ts) with docker's own
// progress in a terminal, so that no later `docker create`, `run` or `compose up` downloads in silence.
//
// It is `docker pull`, not `docker compose pull`: it draws the same progress whatever the version of Compose is, and
// writes it to stdout but the reason of a failure to stderr, so the reason can be read while the progress is shown.
import YAML from 'yaml';

import { onInterrupt } from '../files/interrupt.js';
import { type DockerContext, DockerFailure } from './context.js';
import { type DockerResult, failureText } from './runner.js';
import { composeEnv } from './settings-files.js';
import { isTerminal, step } from './step.js';

/** When to pull: `always` (the default; a failed pull fails) or `missing` (only when the engine lacks the image). */
export type PullPolicy = 'always' | 'missing';

/** The images of the services beside the server in a compose.yaml (Varnish, Jaeger), each pinned by its digest. */
export function extraImages(compose: string): string[] {
  const { services } = YAML.parse(compose, { merge: true }) as { services: Record<string, { image: string }> };
  const extras = Object.entries(services).filter(([name]) => name !== 'foliwake');
  return extras.map(([, { image }]) => image);
}

async function isOnEngine(ctx: DockerContext, image: string): Promise<boolean> {
  const local = await ctx.docker.run(['image', 'inspect', '--format', '{{.Id}}', image]);
  return local.code === 0;
}

/** `docker pull`; a signal that ends this process ends it too. */
async function pull(ctx: DockerContext, image: string): Promise<DockerResult> {
  const abort = new AbortController();
  const release = onInterrupt(() => abort.abort());
  const call = { env: composeEnv(ctx.env), signal: abort.signal };
  try {
    if (isTerminal(ctx)) return await ctx.docker.shown(['pull', image], call);
    return await ctx.docker.run(['pull', '--quiet', image], call);
  } finally {
    release();
  }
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
async function download(ctx: DockerContext, image: string, hint = ''): Promise<void> {
  const name = nameOf(image);
  const words = { doing: `Downloading ${name}`, done: `Downloaded ${name}`, isDrawnByDocker: true };
  await step(ctx, words, async () => {
    const pulled = await pull(ctx, image);
    if (pulled.code === 0) return;
    const reason = failureText(pulled);
    throw new DockerFailure(`Could not pull ${image}: ${reason}${signInHint(image, pulled)}${hint}`);
  });
}

/** Downloads those of `images` that are not on the engine. */
export async function downloadMissing(ctx: DockerContext, images: readonly string[]): Promise<void> {
  for (const image of images) if (!(await isOnEngine(ctx, image))) await download(ctx, image);
}

/**
 * The server image. A failed pull always fails the command (an expired registry sign-in must not pass for "up to
 * date"); an image already on the engine is used without pulling only with the `missing` policy, chosen explicitly
 * (`install --pull missing`).
 */
export async function pullImage(ctx: DockerContext, image: string, policy: PullPolicy = 'always'): Promise<void> {
  if (policy === 'always') {
    return download(ctx, image, ' An image built on this engine is used with `install --pull missing`.');
  }
  if (!(await isOnEngine(ctx, image))) return download(ctx, image);
  ctx.err(`Using ${image} as it is on this engine (--pull missing).`);
}

// The Foliwake servers that run in Docker on this computer, for the question which server to connect to. It is only an
// offer: without Docker, or when Docker does not answer soon, there are none, and nothing is said about it.
import { isLoopbackHost } from '../settings.js';
import type { DockerContext } from './context.js';
import { type Instance, containerOf, discoverInstances } from './instance.js';
import { processDockerContext } from './process-context.js';
import type { DockerRunner } from './runner.js';

export interface LocalServer {
  /** The name of the instance. */
  name: string;
  origin: string;
}

const DOCKER_MS = 3000;

/** The same docker, for questions that may not take longer than `signal`. */
const within = (docker: DockerRunner, signal: AbortSignal): DockerRunner => ({
  ...docker,
  run: (args, call) => docker.run(args, { ...call, signal }),
});

/** Where a running instance is reached on this computer; one with a public address is reached elsewhere. */
function localServer(instance: Instance): LocalServer[] {
  const server = containerOf(instance, 'server');
  const origin = server?.env.publicOrigin ?? null;
  if (server?.state !== 'running' || origin === null || !URL.canParse(origin)) return [];
  return isLoopbackHost(new URL(origin).host) ? [{ name: instance.name, origin: new URL(origin).origin }] : [];
}

export async function localServers(ctx: DockerContext = processDockerContext(false)): Promise<LocalServer[]> {
  const docker = within(ctx.docker, AbortSignal.timeout(DOCKER_MS));
  try {
    return (await discoverInstances({ ...ctx, docker, err: () => {} })).flatMap(localServer);
  } catch {
    return [];
  }
}

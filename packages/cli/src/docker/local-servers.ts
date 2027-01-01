// The Foliwake servers that run in Docker on this computer, for the question which server to connect to. It is only an
// offer: without Docker, or when Docker does not answer soon, there are none, and nothing is said about it.
import { isLoopbackHost } from '../settings.js';
import type { DockerContext } from './context.js';
import { type ContainerInfo, type Instance, type PublishedPort, containerOf, discoverInstances } from './instance.js';
import { checkEngineIsHere } from './mounts.js';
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

const HERE = new Set(['', '0.0.0.0', '::', '127.0.0.1', '::1']);
/** The port of the server in its container. */
const SERVER_PORT = 8080;

/** Whether the container itself publishes this address of this computer: another program may have the port now. */
function publishes({ ports }: ContainerInfo, { host, port }: URL): boolean {
  const wanted = Number(port || 80);
  const isPublished = (each: PublishedPort): boolean =>
    each.containerPort === SERVER_PORT && each.port === wanted && HERE.has(each.host);
  return isLoopbackHost(host) && ports.some(isPublished);
}

/** Where a running instance is reached on this computer; one with a public address is reached elsewhere. */
function localServer(instance: Instance): LocalServer[] {
  const server = containerOf(instance, 'server');
  const address = server?.env.publicOrigin ?? '';
  if (server?.state !== 'running' || !URL.canParse(address)) return [];
  const url = new URL(address);
  return publishes(server, url) ? [{ name: instance.name, origin: url.origin }] : [];
}

export async function localServers(ctx: DockerContext = processDockerContext(false)): Promise<LocalServer[]> {
  const quiet = { ...ctx, docker: within(ctx.docker, AbortSignal.timeout(DOCKER_MS)), err: () => {} };
  try {
    await checkEngineIsHere(quiet, 'The list of servers');
    return (await discoverInstances(quiet)).flatMap(localServer);
  } catch {
    return [];
  }
}

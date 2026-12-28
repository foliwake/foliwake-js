// `foliwake dev` without the engine on this computer: the engine's own `dev` in a throwaway container of the
// Foliwake image, the one the local Docker instance runs. The folder is bind-mounted at the same path (so the
// paths in messages are this computer's; /site on Windows) and the dev port is published on 127.0.0.1 only.
// The container gets none of this process's environment, runs as this user, and is removed when dev stops.
import { randomBytes } from 'node:crypto';

import { DEFAULT_IMAGE } from '../docker/compose-file.js';
import { type DockerContext, DockerUsageError } from '../docker/context.js';
import { checkDaemon } from '../docker/engine.js';
import { downloadMissing } from '../docker/images.js';
import { type Instance, containerOf, discoverInstances } from '../docker/instance.js';
import { canListen } from '../docker/ports.js';
import { readConnection } from '../remote/connection.js';

export const DEV_PORT = 3000;

/**
 * The engine's dev server listens on 127.0.0.1 unless told otherwise; in the container it must listen on every
 * interface of the container for the published port to reach it. The host publishes it on loopback only.
 */
const LISTEN_EVERYWHERE = 'FOLIWAKE_DEV_LISTEN_HOST=0.0.0.0';

/** The image sets FOLIWAKE_CONFIG to its server's file; empty, the engine uses the folder's configuration. */
const NO_SERVER_CONFIG = 'FOLIWAKE_CONFIG=';

/** The flags of `dev` in local mode, and the image to run it in. */
export interface ContainerDevRequest {
  port: number | undefined;
  watch: boolean | undefined;
  polling: boolean | undefined;
  content: string | undefined;
  config: string | undefined;
  site: string | undefined;
  image: string | undefined;
}

/** The image `dev` runs in, and why that one (printed). */
export interface DevImage {
  image: string;
  from: string;
}

/** What one `docker run` of the engine's `dev` needs. */
export interface DevRun {
  /** This computer's folder. */
  cwd: string;
  /** The folder in the container. */
  mount: string;
  port: number;
  image: string;
  /** Attach a terminal (stdin and stdout are one). */
  tty: boolean;
  /** `uid:gid` of this user, or null where there is none (Windows). */
  user: string | null;
  /** The container's name, for `docker stop` on SIGTERM. */
  name: string;
}

/** Where this computer's folder is in the container: the same path; /site on Windows. */
export function mountPoint(cwd: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? '/site' : cwd;
}

const withoutSlash = (origin: string): string => origin.replace(/\/+$/, '');

/** True when the instance's server is reached at `origin` (its public address). */
function servesOrigin(instance: Instance, origin: string): boolean {
  const own = containerOf(instance, 'server')?.env.publicOrigin;
  return own !== null && own !== undefined && withoutSlash(own) === withoutSlash(origin);
}

/** The instance this folder is linked to (by its server's address), else the only one that has a server. */
export function devInstance(instances: readonly Instance[], cwd: string): Instance | null {
  const withServer = instances.filter((instance) => containerOf(instance, 'server'));
  const linkedTo = readConnection(cwd)?.server;
  const linked = linkedTo ? withServer.find((instance) => servesOrigin(instance, linkedTo)) : undefined;
  if (linked) return linked;
  return withServer.length === 1 ? withServer[0] : null;
}

/** --image, else the exact image the matching instance's server runs, else the default image. */
export async function devImage(ctx: DockerContext, given: string | undefined, cwd: string): Promise<DevImage> {
  if (given) return { image: given, from: '--image' };
  const instance = devInstance(await discoverInstances(ctx), cwd);
  const server = instance ? containerOf(instance, 'server') : undefined;
  if (instance && server) return { image: server.imageId, from: `the image of instance ${instance.name}` };
  return { image: DEFAULT_IMAGE, from: 'no instance of this folder on this Docker engine' };
}

/** The engine's `dev` command line: the same port inside, the local flags as given. */
export function engineDevArgs(request: ContainerDevRequest, port: number): string[] {
  const args = ['dev', '--port', String(port)];
  if (request.watch) args.push('--watch');
  if (request.polling !== undefined) args.push(request.polling ? '--watch-polling' : '--no-watch-polling');
  for (const name of ['config', 'site', 'content'] as const) {
    const value = request[name];
    if (value !== undefined) args.push(`--${name}`, value);
  }
  return args;
}

/**
 * This user's uid has no entry in the image's /etc/passwd: HOME and SHELL are given, so nothing asks for one
 * (oclif reads the shell from the passwd entry when SHELL is unset).
 */
const AS_ANY_USER = ['-e', 'HOME=/tmp', '-e', 'SHELL=/bin/sh'];

/** The same hardening as the instance's server: read-only root, a private /tmp, no new privileges. */
const HARDENING = ['--read-only', '--tmpfs', '/tmp', '--security-opt', 'no-new-privileges:true'];

/** The `docker run` options of every engine command on a project folder: the folder, its environment, its user. */
export function engineContainer({ cwd, mount, user }: Pick<DevRun, 'cwd' | 'mount' | 'user'>): string[] {
  const folder = ['--mount', `type=bind,source=${cwd},target=${mount}`, '--workdir', mount];
  const env = ['-e', NO_SERVER_CONFIG, ...AS_ANY_USER];
  return [...folder, ...env, ...(user ? ['--user', user] : []), ...HARDENING];
}

/** `docker run …` of the engine's `dev` in a throwaway container. */
export function dockerRunArgs(run: DevRun, engineArgs: readonly string[]): string[] {
  const terminal = run.tty ? ['-i', '-t'] : ['-i'];
  const port = ['-p', `127.0.0.1:${run.port}:${run.port}`, '-e', LISTEN_EVERYWHERE];
  const options = [...terminal, '--name', run.name, ...port, ...engineContainer(run)];
  return ['run', '--rm', ...options, run.image, ...engineArgs];
}

/** `uid:gid` of this process, so files the engine writes in the folder are this user's. */
export function hostUser(): string | null {
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  return uid === undefined || gid === undefined ? null : `${uid}:${gid}`;
}

/** Docker's --mount splits its value at commas. */
export function refuseUnmountable(cwd: string, what: string): void {
  if (!cwd.includes(',')) return;
  throw new DockerUsageError(`${what} in Docker cannot mount a folder whose path holds a comma: ${cwd}`);
}

/** Refuses what the container cannot do before anything starts. */
async function checkRun(ctx: DockerContext, cwd: string, port: number): Promise<void> {
  if (port === 0) throw new DockerUsageError('--port 0 does not apply when dev runs in Docker: name a port.');
  refuseUnmountable(cwd, 'dev');
  await checkDaemon(ctx);
  if (!(await (ctx.portFree ?? canListen)('127.0.0.1', port))) {
    throw new DockerUsageError(`Port ${port} is already in use. Stop the other process or pass --port <n>.`);
  }
}

/**
 * Runs `attach` with the container's lifetime tied to this process: Ctrl+C reaches the container through
 * docker itself (the terminal, or its signal proxy), so this process waits for it; SIGTERM and SIGHUP stop it.
 */
async function tiedTo(ctx: DockerContext, name: string, attach: () => Promise<number>): Promise<number> {
  const waitForDocker = () => {};
  const stop = () => void ctx.docker.run(['stop', name]);
  process.on('SIGINT', waitForDocker);
  process.on('SIGTERM', stop);
  process.on('SIGHUP', stop);
  try {
    return await attach();
  } finally {
    process.off('SIGINT', waitForDocker);
    process.off('SIGTERM', stop);
    process.off('SIGHUP', stop);
  }
}

/** `foliwake dev` in Docker until Ctrl+C; the exit code of the engine's `dev` (2: a refused command line). */
export async function runDevInContainer(
  ctx: DockerContext,
  request: ContainerDevRequest,
  cwd: string = process.cwd(),
): Promise<number> {
  const port = request.port ?? DEV_PORT;
  await checkRun(ctx, cwd, port);
  const { image, from } = await devImage(ctx, request.image, cwd);
  const mount = mountPoint(cwd);
  ctx.err(`The Foliwake engine serves dev in Docker: ${image} (${from}); this folder is ${mount} there.`);
  await downloadMissing(ctx, [image]);
  const tty = process.stdin.isTTY === true && process.stdout.isTTY === true;
  const name = `foliwake-dev-${randomBytes(4).toString('hex')}`;
  const run: DevRun = { cwd, mount, port, image, tty, user: hostUser(), name };
  return tiedTo(ctx, name, () => ctx.docker.attached(dockerRunArgs(run, engineDevArgs(request, port))));
}

// Files of this computer that a helper container sees by a read-only mount: nothing copies them into Docker.
import { type DockerContext, DockerUsageError } from './context.js';

export interface Mounted {
  source: string;
  /** Where the helper has it. */
  target: string;
}

const LOCAL_ENGINE = /^(unix|npipe|fd):|^tcp:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|$)/;

/** Where the engine is that `docker` talks to, by DOCKER_HOST or the present context; '': Docker does not say. */
export async function engineHost(ctx: DockerContext): Promise<string> {
  const asked = await ctx.docker.run(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  return asked.code === 0 ? asked.stdout.trim() : '';
}

/**
 * A mount is of the computer where the engine runs: from another one it would bring a wrong file, or none. `flag`: who
 * asks for the mount.
 */
export async function checkEngineIsHere(ctx: DockerContext, flag: string, otherwise = ''): Promise<void> {
  const host = await engineHost(ctx);
  if (LOCAL_ENGINE.test(host)) return;
  const where = host === '' ? 'Docker does not say where the present one runs' : 'the present one runs elsewhere';
  throw new DockerUsageError(`${flag} needs the Docker engine of this computer; ${where}.${otherwise}`);
}

/** One value of `--mount` is a line of CSV: a path may have a comma or a quote. */
const csvField = (text: string): string => (/[",]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** The value of `--mount` for one file. */
export const mountOf = ({ source, target }: Mounted): string =>
  ['type=bind', `source=${source}`, `target=${target}`, 'readonly'].map(csvField).join(',');

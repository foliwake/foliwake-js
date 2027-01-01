// After every write of an instance's files, Compose itself says what it reads: `docker compose …
// config --format json`, kept in memory only (it holds the secrets; it is never printed or logged).
// Every key of the block must come out as the CLI wrote it in the server's environment (the .env is
// its env_file, so each of its variables is there). Anything else (an operator's line that
// overrides one, a quote left open that swallows the block) is refused, naming the keys, never their
// values; the caller (undoUnlessDone, settings-files.ts) puts the previous files back byte for byte.
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import type { EnvFile } from './env-block.js';
import { ENV_KEYS, type EnvKey, isManaged } from './env-keys.js';
import { composePlatform } from './platform.js';
import { composeArgs, composeEnv, instanceDir, withStagedFiles, writeInstanceFiles } from './settings-files.js';

/** The environment of the server as Compose reads it: every variable of the .env, its env_file, is in it. */
export async function serverEnvironment(
  ctx: DockerContext,
  name: string,
  dir = instanceDir(ctx.env, name),
): Promise<Record<string, string>> {
  const result = await ctx.docker.run(composeArgs(ctx.env, name, ['config', '--format', 'json'], dir), {
    env: composeEnv(ctx.env),
  });
  if (result.code !== 0) {
    // Compose's message can quote a line of the file: it is not repeated here.
    throw new DockerUsageError(
      `Compose cannot read the settings of ${name}. Nothing was changed. To see why: docker compose -p ` +
        `${name} --project-directory ${instanceDir(ctx.env, name)} config --quiet`,
    );
  }
  let environment: Record<string, unknown>;
  try {
    const config = JSON.parse(result.stdout) as { services?: { foliwake?: { environment?: Record<string, unknown> } } };
    environment = config.services?.foliwake?.environment ?? {};
  } catch {
    throw new DockerFailure(`docker compose config of ${name} did not answer in JSON.`);
  }
  const texts = Object.entries(environment).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
  // Compose prints a `$` of a value as `$$` (so its output can be read again).
  return Object.fromEntries(texts.map(([key, value]) => [key, value.replaceAll('$$', '$')]));
}

/** The keys whose effective value differs from what the CLI wrote (empty: all as written). */
export const differingKeys = (environment: Record<string, string>, values: EnvFile['values']): EnvKey[] =>
  ENV_KEYS.filter((key) => isManaged(key, values) && (environment[key] ?? '') !== (values[key] ?? ''));

function overridden(dir: string, differing: readonly EnvKey[]): DockerUsageError {
  const them = differing.length > 1 ? 'them' : 'it';
  return new DockerUsageError(
    `In ${dir}/.env, Compose does not read ${differing.join(', ')} as foliwake docker wrote ${them}: ` +
      `a line outside its block sets ${them} too, or a quote left open runs into the block. Nothing was changed. ` +
      'Compose takes the last definition in the file; remove the other definition (or close the quote) ' +
      'and run the command again.',
  );
}

/**
 * Writes the files and checks them with Compose; refuses on any difference. It runs within undoUnlessDone, which puts
 * back what was there. Returns the folder and the platform Compose starts the containers on.
 */
export async function writeVerified(
  ctx: DockerContext,
  name: string,
  files: { compose: string; env: EnvFile },
): Promise<{ dir: string; platform: string }> {
  const dir = writeInstanceFiles(ctx.env, name, files);
  return { dir, platform: await verifiedPlatform(ctx, name, files.env, dir) };
}

/** The platform Compose starts the containers on, when it reads the files in `read` as the CLI wrote them. */
async function verifiedPlatform(ctx: DockerContext, name: string, env: EnvFile, read: string): Promise<string> {
  const environment = await serverEnvironment(ctx, name, read);
  const differing = differingKeys(environment, env.values);
  if (differing.length) throw overridden(instanceDir(ctx.env, name), differing);
  return composePlatform(ctx, environment);
}

/** writeVerified without the write: refuses settings that Compose would read differently; the platform. */
export const checkSettings = (
  ctx: DockerContext,
  name: string,
  files: { compose: string; env: EnvFile },
): Promise<string> => withStagedFiles(ctx.env, files, (staged) => verifiedPlatform(ctx, name, files.env, staged));

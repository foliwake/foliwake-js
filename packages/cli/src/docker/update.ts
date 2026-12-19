// `update` (pull and recreate; the data volume stays) and `configure` (change answers of
// `install`, then recreate). Both need the instance's files on this computer; both regenerate
// compose.yaml from the template of this CLI, so a newer CLI brings its template along.
import { traceUrlTemplateProblem } from './trace-url.js';
import { askerOf } from './asker.js';
import { backupInstance } from './backup.js';
import { applyCache, cacheOf, chooseCache } from './cache-plan.js';
import { composeFile } from './compose-file.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { jaegerTraceUrl, originProblem, proxyTrustOf } from './install-plan.js';
import { type PullPolicy, pullImage } from './install.js';
import { type Instance, TRACES_MODES, type TracesMode, containerOf } from './instance.js';
import { translatePortError } from './lifecycle.js';
import { parsePort, portProblem, portsInUse, firstFreePort, DEFAULT_JAEGER_PORT } from './ports.js';
import { discoverInstances, foreignUse } from './instance.js';
import { failureText } from './runner.js';
import type { EnvFile } from './env-block.js';
import type { EnvValues } from './env-keys.js';
import { writeVerified } from './env-verify.js';
import { composeArgs, composeEnv, instanceDir, readEnvFile } from './settings-files.js';
import {
  type SliceRequest,
  applySlices,
  dropSlicesFor,
  prepareVarnish,
  refuseOfferForAnotherVarnish,
  refuseOfferWithChange,
  reportSlices,
  runningSlices,
  settleSlices,
  slicesOf,
} from './slice-steps.js';

async function filesOf(ctx: DockerContext, instance: Instance): Promise<EnvFile> {
  const files = await readEnvFile(ctx.env, instance.name);
  if (!files) {
    throw new DockerUsageError(
      `The settings of ${instance.name} are not on this computer (${instanceDir(ctx.env, instance.name)}); ` +
        `\`update\` and \`configure\` need them. start, stop, restart, logs, link and remove work without ` +
        `them.`,
    );
  }
  return files;
}

const tracesOf = (files: EnvFile, instance: Instance): TracesMode => {
  const value = files.values.FOLIWAKE_TRACES ?? containerOf(instance, 'server')?.traces ?? 'none';
  return (TRACES_MODES as readonly string[]).includes(value) ? (value as TracesMode) : 'none';
};

/** The compose.yaml of the instance's settings (its traces, its cache and the storages of that cache). */
function composeFileOf(ctx: DockerContext, instance: Instance, files: EnvFile): Promise<string> {
  const traces = tracesOf(files, instance);
  const cache = cacheOf(files.values);
  const sliceStorage = slicesOf(files.values).storage !== null;
  return composeFile({ name: instance.name, traces, cliVersion: ctx.cliVersion, cache, sliceStorage });
}

async function writeSettings(ctx: DockerContext, instance: Instance, files: EnvFile): Promise<void> {
  const compose = await composeFileOf(ctx, instance, files);
  await writeVerified(ctx, instance.name, { compose, env: files });
}

/** `compose up` with the files on disk. */
async function bringUp(ctx: DockerContext, instance: Instance): Promise<void> {
  const upArgs = composeArgs(ctx.env, instance.name, [
    'up',
    '-d',
    '--wait',
    '--wait-timeout',
    '180',
    '--remove-orphans',
  ]);
  const up = await ctx.docker.run(upArgs, { env: composeEnv(ctx.env) });
  if (up.code !== 0) {
    throw new DockerFailure(
      `${instance.name} did not start: ${translatePortError(failureText(up), instance.name)}\nSee \`foliwake ` +
        `docker logs ${instance.name}\`.`,
    );
  }
}

async function imageFacts(ctx: DockerContext, ref: string): Promise<{ id: string; digest: string | null } | null> {
  const result = await ctx.docker.run(['image', 'inspect', '--format', 'json', ref]);
  if (result.code !== 0) return null;
  const [image] = JSON.parse(result.stdout) as Array<{ Id: string; RepoDigests?: string[] }>;
  return image ? { id: image.Id, digest: image.RepoDigests?.[0] ?? null } : null;
}

const short = (id: string) => id.replace(/^sha256:/, '').slice(0, 12);

/**
 * Before the switch: a backup of the data volume (./backup.ts), unless the caller skips it. It runs in the
 * image the instance switches to (`image`, an id): a backup the old image cannot take still precedes the update.
 */
async function backupBeforeSwitch(ctx: DockerContext, instance: Instance, image: string, backup: boolean) {
  if (!containerOf(instance, 'server')) return;
  if (!backup) {
    ctx.err(`No backup was taken (--no-backup).`);
    return;
  }
  const file = await backupInstance(ctx, instance, undefined, image);
  ctx.out(`Backed up the data of ${instance.name} to ${file} before the update.`);
}

/**
 * After the switch: every site's caches drop their HTML, which the old engine composed
 * (`foliwake data refresh-caches` in the new server). A failure is reported; the update stands.
 */
async function refreshCaches(ctx: DockerContext, instance: Instance): Promise<void> {
  const exec = ['exec', '-T', 'foliwake', 'foliwake', 'data', 'refresh-caches'];
  const ran = await ctx.docker.run(composeArgs(ctx.env, instance.name, exec), { env: composeEnv(ctx.env) });
  for (const line of ran.stdout.trim().split('\n').filter(Boolean)) ctx.out(`  cache refresh ${line}`);
  if (ran.code !== 0) {
    ctx.err(`Some caches were not refreshed: ${failureText(ran)}`);
    ctx.err(`Run it again: foliwake docker exec ${instance.name} -- data refresh-caches`);
  }
}

type ImageFacts = NonNullable<Awaited<ReturnType<typeof imageFacts>>>;

/** The image an update switches to. */
interface Candidate {
  ref: string;
  facts: ImageFacts;
  /** The pull gave the name `ref` another image than before: it is given back until the switch. */
  isMoved: boolean;
}

/** Gives the name `ref` to an image that is on this engine. */
async function nameImage(ctx: DockerContext, id: string, ref: string): Promise<void> {
  const named = await ctx.docker.run(['tag', id, ref]);
  if (named.code === 0) return;
  throw new DockerFailure(`The image ${short(id)} could not be named ${ref}, code ${named.code}.`);
}

/**
 * The image `ref`, pulled as `pull` says. Nothing the instance is made from changes: not its files, and not what the
 * image name in them stands for. A pull gives the name to the new image, so the name goes back to the one it had at
 * once; the new image is known by its id until the switch. An update that fails or is killed before that leaves an
 * instance that starts as it was.
 */
async function candidateImage(ctx: DockerContext, name: string, ref: string, pull: PullPolicy): Promise<Candidate> {
  const before = await imageFacts(ctx, ref);
  await pullImage(ctx, name, ref, pull, () => ctx.docker.run(['pull', '--quiet', ref]));
  const facts = await imageFacts(ctx, ref);
  if (!facts) throw new DockerFailure(`The image ${ref} is not on this engine after the pull.`);
  const isMoved = before !== null && before.id !== facts.id;
  if (isMoved) await nameImage(ctx, before.id, ref);
  return { ref, facts, isMoved };
}

/** How to get back to the image the server runs now: the reference, and the flags for it. Null without a server. */
async function wayBack(ctx: DockerContext, instance: Instance): Promise<{ image: string; flags: string } | null> {
  const server = containerOf(instance, 'server');
  if (!server) return null;
  const facts = await imageFacts(ctx, server.imageId);
  // A registry image rolls back by its digest (pulled again if need be); a local build only by its
  // id, which no registry has: that takes --pull missing.
  if (facts?.digest) return { image: facts.digest, flags: '' };
  return { image: server.imageId, flags: ' --pull missing' };
}

/**
 * The containers change to these settings; the files are written once, as they will run. With a `candidate` its name
 * stands for the new image after the files are written: they suit both images, the files before may not.
 */
async function applySettings(
  ctx: DockerContext,
  instance: Instance,
  files: EnvFile,
  candidate?: Candidate,
): Promise<void> {
  await prepareVarnish(ctx, instance, files.values);
  await writeSettings(ctx, instance, files);
  if (candidate?.isMoved) await nameImage(ctx, candidate.facts.id, candidate.ref);
  await bringUp(ctx, instance);
}

/** What became of slices: why they had to go, if they did; what runs now; what changed. */
async function reportChange(
  ctx: DockerContext,
  instance: Instance,
  { values }: EnvFile,
  { gone, rulesTimeoutMs }: { gone: string | null; rulesTimeoutMs?: number },
): Promise<void> {
  if (gone) ctx.err(gone);
  await reportSlices(ctx, instance.name, values, runningSlices(instance), rulesTimeoutMs);
}

/**
 * `update [--image REF] [--pull missing] [--no-backup]`: pull, compare; when the image changed, back up the
 * data volume, recreate, then refresh every site's cached HTML. A failed pull fails; `--pull missing`
 * (explicit) uses an image already on this engine, e.g. to roll back to a local build by its id. With an image that
 * does not know slices of large files, their settings go in the same step (slice-steps.ts).
 *
 * The files of the instance, and the image that the name in them stands for, stay as they are until the pull, the
 * questions to the image and the backup have succeeded.
 */
export async function runUpdate(
  ctx: DockerContext,
  instance: Instance,
  image: string | undefined,
  pull: PullPolicy = 'always',
  { backup = true, rulesTimeoutMs }: { backup?: boolean } & WaitOptions = {},
): Promise<number> {
  const { name } = instance;
  const files = await filesOf(ctx, instance);
  if (image !== undefined) files.values.FOLIWAKE_IMAGE = image;
  const ref = files.values.FOLIWAKE_IMAGE as string;
  const candidate = await candidateImage(ctx, name, ref, pull);
  const { id } = candidate.facts;
  const gone = await dropSlicesFor(ctx, name, files.values, ref, id);
  const server = containerOf(instance, 'server');
  if (server && server.imageId === id && server.image === ref) {
    // Compose recreates the container only if its settings changed (a line added to .env).
    await applySettings(ctx, instance, files, candidate);
    ctx.out(`${name} is already up to date (${ref} @${short(id)}); its settings are applied.`);
  } else {
    await switchImage(ctx, instance, files, { candidate, backup });
  }
  await reportChange(ctx, instance, files, { gone, rulesTimeoutMs });
  return 0;
}

/** The instance on another image: the backup, the switch, the caches, and the way back. */
async function switchImage(
  ctx: DockerContext,
  instance: Instance,
  files: EnvFile,
  { candidate, backup }: { candidate: Candidate; backup: boolean },
): Promise<void> {
  const server = containerOf(instance, 'server');
  const back = await wayBack(ctx, instance);
  if (back) files.values.FOLIWAKE_PREVIOUS_IMAGE = back.image;
  await backupBeforeSwitch(ctx, instance, candidate.facts.id, backup);
  await applySettings(ctx, instance, files, candidate);
  await refreshCaches(ctx, instance);
  const from = server ? `${server.image} @${short(server.imageId)}` : '(no container)';
  const to = `${candidate.ref} @${short(candidate.facts.id)}`;
  ctx.out(`Updated ${instance.name}: ${from} → ${to}. The data volume is unchanged.`);
  if (back) ctx.out(`Roll back: foliwake docker update ${instance.name} --image ${back.image}${back.flags}`);
}

interface WaitOptions {
  /** How long Varnish may take to run the rules for slices after a start (ms). */
  rulesTimeoutMs?: number;
}

export interface ConfigureRequest extends SliceRequest {
  traces?: string;
  port?: string;
  bind?: string;
  publicOrigin?: string;
  domain?: string;
  image?: string;
  jaegerStore?: string;
  jaegerPort?: string;
  otlpEndpoint?: string;
  /** The collector's trace page with `{traceId}`; '' removes it. Only with external traces. */
  traceUrlTemplate?: string;
  /** `none` or `varnish` (cache-plan.ts), with its port. */
  cache?: string;
  cachePort?: string;
}

/** --trace-url-template: set the collector's trace page, or remove it with ''. */
function applyTraceUrl(values: EnvValues, template: string | undefined): void {
  if (template === undefined) return;
  if (template === '') {
    delete values.FOLIWAKE_TRACE_URL_TEMPLATE;
    return;
  }
  const problem = traceUrlTemplateProblem(template);
  if (problem) throw new DockerUsageError(`--trace-url-template: ${problem}`);
  values.FOLIWAKE_TRACE_URL_TEMPLATE = template;
}

async function applyTraces(
  ctx: DockerContext,
  instance: Instance,
  values: EnvValues,
  request: ConfigureRequest,
  used: Map<number, string>,
): Promise<void> {
  const traces = request.traces as TracesMode;
  if (!TRACES_MODES.includes(traces))
    throw new DockerUsageError(`--traces must be none, jaeger or external; got ${JSON.stringify(request.traces)}.`);
  const was = values.FOLIWAKE_TRACES;
  const previous = {
    store: values.JAEGER_CONFIG,
    port: values.JAEGER_UI_PORT ? parsePort(values.JAEGER_UI_PORT) : null,
  };
  values.FOLIWAKE_TRACES = traces;
  delete values.JAEGER_CONFIG;
  delete values.JAEGER_UI_PORT;
  if (traces === 'none') {
    const traceKeys = [
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      'OTEL_EXPORTER_OTLP_HEADERS',
      'FOLIWAKE_ENVIRONMENT',
      'FOLIWAKE_TRACE_URL_TEMPLATE',
    ] as const;
    for (const key of traceKeys) {
      delete values[key];
    }
    return;
  }
  // The link to this instance's Jaeger goes with it; a collector's template stays unless replaced.
  if (was === 'jaeger') delete values.FOLIWAKE_TRACE_URL_TEMPLATE;
  values.FOLIWAKE_ENVIRONMENT = instance.name;
  if (traces === 'external') {
    const endpoint = request.otlpEndpoint ?? (was === 'external' ? values.OTEL_EXPORTER_OTLP_ENDPOINT : undefined);
    if (!endpoint || !/^https?:\/\/\S+$/.test(endpoint))
      throw new DockerUsageError('--traces external needs --otlp-endpoint (an http(s) address).');
    values.OTEL_EXPORTER_OTLP_ENDPOINT = endpoint;
    let headers = ctx.env.OTEL_EXPORTER_OTLP_HEADERS ?? '';
    if (!headers && ctx.interactive) {
      headers = await askerOf(ctx).secret('OTLP headers (key=value,…; Enter to keep or leave none)', {
        optional: true,
      });
    }
    if (headers) values.OTEL_EXPORTER_OTLP_HEADERS = headers;
    else if (was !== 'external') delete values.OTEL_EXPORTER_OTLP_HEADERS;
    applyTraceUrl(values, request.traceUrlTemplate);
    return;
  }
  // Jaeger already there: what is not given stays as it is (its store, its UI port).
  const keep = was === 'jaeger';
  if (!keep) {
    const foreign = await foreignUse(ctx, instance.name);
    if (foreign) {
      throw new DockerUsageError(
        `Jaeger is not added: ${foreign} has a name of this instance but is not part of it, and Compose would ` +
          `use it. It is left alone.`,
      );
    }
  }
  const store = request.jaegerStore ?? (keep ? previous.store : undefined) ?? 'memory';
  if (store !== 'memory' && store !== 'badger')
    throw new DockerUsageError(`--jaeger-store must be memory or badger; got ${JSON.stringify(store)}.`);
  // The server's own port is taken too: the UI never gets it.
  const reserved = new Map(used);
  reserved.set(Number(values.FOLIWAKE_HOST_PORT), `${instance.name} (its server)`);
  const ownUi = containerOf(instance, 'jaeger')?.ports.find((published) => published.containerPort === 16686)?.port;
  let port: number | null;
  if (request.jaegerPort !== undefined) {
    port = parsePort(request.jaegerPort);
    if (port === null)
      throw new DockerUsageError(`--jaeger-port must be a port number; got ${JSON.stringify(request.jaegerPort)}.`);
    const problem = port === ownUi ? null : await portProblem(ctx, reserved, '127.0.0.1', port);
    if (problem) throw new DockerUsageError(`Jaeger UI port ${problem}.`);
  } else if (keep && previous.port !== null) port = previous.port;
  else port = await firstFreePort(ctx, reserved, '127.0.0.1', DEFAULT_JAEGER_PORT);
  if (port === null) throw new DockerUsageError('No usable port for the Jaeger UI: choose one with --jaeger-port.');
  values.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://jaeger:4318';
  delete values.OTEL_EXPORTER_OTLP_HEADERS;
  values.JAEGER_CONFIG = store;
  values.JAEGER_UI_PORT = String(port);
  values.FOLIWAKE_TRACE_URL_TEMPLATE = jaegerTraceUrl(port);
}

/** --cache / --cache-port; the port the instance's own Varnish publishes now stays its own. */
async function configureCache(
  ctx: DockerContext,
  instance: Instance,
  values: EnvValues,
  request: ConfigureRequest,
  used: Map<number, string>,
): Promise<void> {
  const own = containerOf(instance, 'cache')?.ports[0]?.port ?? null;
  const cache = request.cache ?? cacheOf(values);
  const typed = request.cachePort === undefined ? null : parsePort(request.cachePort);
  if (cache === 'varnish' && own !== null && (request.cachePort === undefined || typed === own)) {
    return applyCache(values, { cache: 'varnish', cachePort: own });
  }
  const reserved = new Map(used);
  reserved.set(Number(values.FOLIWAKE_HOST_PORT), `${instance.name} (its server)`);
  const bind = values.FOLIWAKE_BIND ?? '127.0.0.1';
  applyCache(values, await chooseCache(ctx, { cache, cachePort: request.cachePort }, reserved, bind));
}

/** Refuses flags that mean nothing, or nothing together. */
function checkFlags(name: string, request: ConfigureRequest): void {
  if (Object.values(request).every((value) => value === undefined)) {
    throw new DockerUsageError(
      'Nothing to change: pass --traces, --port, --bind, --public-origin, --domain, --image, --jaeger-store, ' +
        '--jaeger-port, --otlp-endpoint, --trace-url-template, --cache, --cache-port, --cache-slices or ' +
        '--offer-slices. The storage is fixed at the first start (see the Docker guide).',
    );
  }
  if (request.traceUrlTemplate !== undefined && request.traces !== undefined && request.traces !== 'external') {
    throw new DockerUsageError('--trace-url-template goes with --traces external (with Jaeger the CLI sets it).');
  }
  if (
    request.traces === undefined &&
    (request.jaegerStore !== undefined || request.jaegerPort !== undefined || request.otlpEndpoint !== undefined)
  ) {
    throw new DockerUsageError('--jaeger-store, --jaeger-port and --otlp-endpoint go with --traces.');
  }
  refuseOfferWithChange(name, request);
}

/** --port; the default public address follows it. */
async function configurePort(
  ctx: DockerContext,
  instance: Instance,
  values: EnvValues,
  request: ConfigureRequest,
  used: Map<number, string>,
): Promise<void> {
  if (request.port === undefined) return;
  const port = parsePort(request.port);
  if (port === null)
    throw new DockerUsageError(`--port must be a port number (1–65535); got ${JSON.stringify(request.port)}.`);
  const own = containerOf(instance, 'server')?.ports.some((published) => published.port === port) ?? false;
  const problem = own ? null : await portProblem(ctx, used, values.FOLIWAKE_BIND ?? '127.0.0.1', port);
  if (problem) throw new DockerUsageError(`Port ${problem}.`);
  const defaultOrigin = values.FOLIWAKE_PUBLIC_ORIGIN === `http://localhost:${values.FOLIWAKE_HOST_PORT}`;
  if (request.publicOrigin === undefined && defaultOrigin) {
    values.FOLIWAKE_PUBLIC_ORIGIN = `http://localhost:${port}`;
  } else if (request.publicOrigin === undefined) {
    ctx.err(
      `The public address stays ${values.FOLIWAKE_PUBLIC_ORIGIN}; change it with --public-origin if it ` +
        `named the old port.`,
    );
  }
  values.FOLIWAKE_HOST_PORT = String(port);
}

/** --public-origin and --domain; the proxy trust follows the address and the bind, as at install. */
function configureAddress(ctx: DockerContext, values: EnvValues, request: ConfigureRequest): void {
  if (request.publicOrigin !== undefined) {
    const problem = originProblem(request.publicOrigin);
    if (problem) throw new DockerUsageError(problem);
    values.FOLIWAKE_PUBLIC_ORIGIN = request.publicOrigin;
  }
  const bind = values.FOLIWAKE_BIND ?? '127.0.0.1';
  if (values.FOLIWAKE_PUBLIC_ORIGIN)
    values.FOLIWAKE_TRUST_PROXY = proxyTrustOf(ctx, values.FOLIWAKE_PUBLIC_ORIGIN, bind);
  if (request.domain !== undefined) values.FOLIWAKE_DOMAIN = request.domain;
}

/** --trace-url-template without --traces: only for traces that go to a collector of the operator's own. */
function configureTraceUrl(values: EnvValues, request: ConfigureRequest): void {
  if (request.traceUrlTemplate === undefined) return;
  if (values.FOLIWAKE_TRACES !== 'external') {
    throw new DockerUsageError(
      '--trace-url-template is for traces sent to your own collector (--traces external); with Jaeger the ' +
        'CLI sets it.',
    );
  }
  applyTraceUrl(values, request.traceUrlTemplate);
}

/** Writes the request into the values. Nothing else is changed; what cannot be is refused. */
async function configureValues(
  ctx: DockerContext,
  instance: Instance,
  values: EnvValues,
  request: ConfigureRequest,
): Promise<void> {
  const slicesBefore = slicesOf(values);
  const others = (await discoverInstances(ctx)).filter((other) => other.name !== instance.name);
  const used = portsInUse(others);
  if (request.bind !== undefined) values.FOLIWAKE_BIND = request.bind;
  await configurePort(ctx, instance, values, request, used);
  configureAddress(ctx, values, request);
  if (request.image !== undefined) values.FOLIWAKE_IMAGE = request.image;
  if (request.traces !== undefined) await applyTraces(ctx, instance, values, request, used);
  if (request.cache !== undefined || request.cachePort !== undefined) {
    await configureCache(ctx, instance, values, request, used);
  } else {
    configureTraceUrl(values, request);
  }
  applySlices(instance.name, values, request, slicesBefore);
}

/**
 * `configure`: change the given settings, then recreate (the data volume stays). The files of the instance stay as they
 * are until everything asked for was found to work with the image and the Varnish.
 */
export async function runConfigure(
  ctx: DockerContext,
  instance: Instance,
  request: ConfigureRequest,
  { rulesTimeoutMs }: WaitOptions = {},
): Promise<number> {
  checkFlags(instance.name, request);
  const files = await filesOf(ctx, instance);
  await configureValues(ctx, instance, files.values, request);
  if (request.offerSlices === true) {
    await refuseOfferForAnotherVarnish(ctx, instance, files.values, await composeFileOf(ctx, instance, files));
  }
  const gone = await settleSlices(ctx, instance.name, files.values, request);
  await applySettings(ctx, instance, files);
  const changed = Object.entries(request)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  ctx.out(
    `Reconfigured ${instance.name} (${changed.join(', ')}); the data volume is unchanged. ` +
      `\`foliwake docker status ${instance.name}\` shows the result.`,
  );
  await reportChange(ctx, instance, files, { gone, rulesTimeoutMs });
  return 0;
}

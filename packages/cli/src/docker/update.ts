// `update` (pull and recreate; the data volume stays) and `configure` (change answers of
// `install`, then recreate). Both need the instance's files on this computer; both regenerate
// compose.yaml from the template of this CLI, so a newer CLI brings its template along.
import { traceUrlTemplateProblem } from './trace-url.js';
import { askerOf } from './asker.js';
import { backupInstance } from './backup.js';
import { applyCache, cacheOf, chooseCache } from './cache-plan.js';
import { DEFAULT_IMAGE, composeOf } from './compose-file.js';
import { type DockerContext, DockerFailure, DockerUsageError } from './context.js';
import { jaegerTraceUrl, originProblem, proxyTrustOf } from './install-plan.js';
import { type ImageFacts, type PullPolicy, downloadMissing, extraImages, imageFacts, pullImage } from './images.js';
import { composePlatform, isPlatform } from './platform.js';
import { type Instance, TRACES_MODES, type TracesMode, containerOf, dataVolume, findInstance } from './instance.js';
import { parsePort, portProblem, portsInUse, firstFreePort, DEFAULT_JAEGER_PORT } from './ports.js';
import { discoverInstances, foreignUse } from './instance.js';
import { failureText, printable } from './runner.js';
import type { EnvFile } from './env-block.js';
import type { EnvValues } from './env-keys.js';
import { checkSettings, serverEnvironment, writeVerified } from './env-verify.js';
import type { HelperImage } from './helper.js';
import { composeArgs, composeEnv, instanceDir, readEnvFile, undoUnlessDone } from './settings-files.js';
import {
  type SliceRequest,
  applySlices,
  finishStorage,
  setOffer,
  slicesKept,
  whyNotKept,
  withholdOffer,
} from './slices.js';
import { startInstance } from './start.js';
import { step } from './step.js';
import {
  type Interrupted,
  type RecordedImage,
  type UpdateRecord,
  interruptedUpdate,
  isImageOf,
  removeUpdateRecord,
  writeUpdateRecord,
} from './update-record.js';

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

/** The compose.yaml of the instance's settings (its traces and its cache). */
const composeFileOf = (ctx: DockerContext, instance: Instance, { values }: EnvFile): Promise<string> =>
  composeOf(instance.name, values, ctx.cliVersion, containerOf(instance, 'server')?.traces ?? undefined);

/** Writes the settings, within undoUnlessDone; what they need to start. */
async function writeSettings(ctx: DockerContext, instance: Instance, files: EnvFile) {
  const compose = await composeFileOf(ctx, instance, files);
  const { platform } = await writeVerified(ctx, instance.name, { compose, env: files });
  return { extras: extraImages(compose), platform };
}

const recreate = (ctx: DockerContext, { name }: Instance, hint?: string): Promise<void> =>
  startInstance(ctx, name, { args: ['--remove-orphans'], hint });

const short = (id: string) => id.replace(/^sha256:/, '').slice(0, 12);

/**
 * Before the switch, while the settings are still the present ones: a backup of the whole instance (./backup.ts),
 * unless the caller skips it. When the present engine is too old for one, the engine it switches to (`next`) makes it.
 */
async function backupBeforeSwitch(ctx: DockerContext, instance: Instance, next: HelperImage, backup: boolean) {
  // Without a server there is still what a restore brought back; without the data there is nothing to keep.
  const hasData = instance.volumes.some((volume) => volume.name === dataVolume(instance.name));
  if (!containerOf(instance, 'server') && !hasData) return;
  if (!backup) {
    ctx.err(`No backup was taken (--no-backup).`);
    return;
  }
  const { file, isWhole } = await backupInstance(ctx, instance, { next });
  const what = isWhole ? `${instance.name}, its data and its settings,` : `the data of ${instance.name}`;
  ctx.out(`Backed up ${what} to ${file} before the update.`);
}

/**
 * After the switch: every site's caches drop their HTML, which the old engine composed
 * (`foliwake data refresh-caches` in the new server). A failure is reported; the update stands.
 */
async function refreshCaches(ctx: DockerContext, instance: Instance): Promise<void> {
  const exec = ['exec', '-T', 'foliwake', 'foliwake', 'data', 'refresh-caches'];
  const refresh = (signal: AbortSignal) =>
    ctx.docker.run(composeArgs(ctx.env, instance.name, exec), { env: composeEnv(ctx.env), signal });
  const ran = await step(ctx, { doing: `Refreshing the cached pages of ${instance.name}` }, refresh);
  for (const line of ran.stdout.trim().split('\n').filter(Boolean)) ctx.out(`  cache refresh ${line}`);
  if (ran.code !== 0) {
    ctx.err(`Some caches were not refreshed: ${failureText(ran)}`);
    ctx.err(`Run it again: foliwake docker exec ${instance.name} -- data refresh-caches`);
  }
}

/**
 * How to go back to an image: a registry image by its digest (pulled again if need be), a local build only by its id,
 * which no registry has: that takes --pull missing.
 */
const rollbackCommand = (name: string, image: string): string =>
  `foliwake docker update ${name} --image ${image}${image.startsWith('sha256:') ? ' --pull missing' : ''}`;

const exactOf = ({ digest, id }: ImageFacts): string => digest ?? id;

/**
 * The image before the switch: the one of the server, or, of a restored instance that was never started, the one its
 * settings name (`present`). Null: that one is not on this engine.
 */
async function imageBefore(
  ctx: DockerContext,
  instance: Instance,
  present: { ref: string; platform: string },
): Promise<RecordedImage | null> {
  const server = containerOf(instance, 'server');
  if (server) {
    const { image, imageId, platform } = server;
    const facts = await imageFacts(ctx, imageId, platform);
    return { image, imageId, platform, exact: facts ? exactOf(facts) : imageId };
  }
  const facts = await imageFacts(ctx, present.ref, present.platform);
  return facts && { image: present.ref, imageId: facts.id, platform: '', exact: exactOf(facts) };
}

/** Whether the server runs this image already: named the same, with the same id, and for the same platform. */
function runsImage(instance: Instance, ref: string, { id, platform }: ImageFacts): boolean {
  const server = containerOf(instance, 'server');
  if (!server || server.image !== ref || server.imageId !== id) return false;
  return server.platform === '' || isPlatform(server.platform, platform);
}

interface UpdateRequest {
  ref: string;
  pull: PullPolicy;
  backup: boolean;
}

interface Switched {
  id: string;
  /** The image before; null: it is not known. */
  before: RecordedImage | null;
  isSwitched: boolean;
  /** The server was started without the offer of slices that its settings had (offerAgain). */
  isOfferWithheld: boolean;
}

/** What the new settings need to start. They are checked, and not written yet: the backup takes the present ones. */
async function checkedSettings(ctx: DockerContext, instance: Instance, files: EnvFile) {
  const compose = await composeFileOf(ctx, instance, files);
  return { extras: extraImages(compose), platform: await checkSettings(ctx, instance.name, { compose, env: files }) };
}

const againOrBack = (name: string, exact: string): string =>
  `Run the same update again to finish it, or \`${rollbackCommand(name, exact)}\` goes back to the image before.`;

/** Compose recreates the container only if its settings changed (a line added to .env). */
const applySettings = (ctx: DockerContext, name: string, hint?: string): Promise<void> =>
  startInstance(ctx, name, {
    args: ['--remove-orphans'],
    hint,
    words: { doing: `Applying the settings of ${name}`, done: `${name} runs with its settings, healthy` },
  });

/**
 * The server runs without the offer of slices, which its settings had: another image or another Varnish could have put
 * slices among the pages. It is started with the offer once Varnish was seen to keep them apart. Else the offer stays
 * off, in the settings too, and the result says why.
 */
async function offerAgain(ctx: DockerContext, instance: Instance, files: EnvFile): Promise<string | null> {
  const problem = await whyNotKept(ctx, instance.name);
  if (problem !== null) return problem;
  await undoUnlessDone(ctx, instance.name, async () => {
    setOffer(files.values);
    await writeSettings(ctx, instance, files);
    await applySettings(ctx, instance.name);
  });
  ctx.out('Varnish keeps slices apart from pages, and readers are told of them on every site of this server.');
  return null;
}

/** The command did what it was for; what became of the offer is told beside it. */
function tell(ctx: DockerContext, problem: string | null): void {
  if (problem !== null) ctx.err(problem);
}

/**
 * Downloads the image, backs up the instance and only then writes the settings and recreates the server, within
 * undoUnlessDone: until the new server runs, whatever fails or stops it leaves the settings as they were. Both images
 * are written down first (update-record.ts): Compose may have switched the container by then, which the next run has to
 * know. `goingBack`: the record of the stopped update that this one takes back; it stays, with the image it began from.
 */
async function switchImage(
  ctx: DockerContext,
  instance: Instance,
  files: EnvFile,
  { ref, pull, backup }: UpdateRequest,
  goingBack: UpdateRecord | null,
): Promise<Switched> {
  const { name } = instance;
  const present = files.values.FOLIWAKE_IMAGE || DEFAULT_IMAGE;
  files.values.FOLIWAKE_IMAGE = ref;
  const { extras, platform } = await checkedSettings(ctx, instance, files);
  // The image to go back to is an exact one; a tag that names it here must not move now.
  if (goingBack) await downloadMissing(ctx, [ref], platform);
  else await pullImage(ctx, ref, platform, pull);
  await downloadMissing(ctx, extras, platform);
  const now = await imageFacts(ctx, ref, platform);
  if (!now) throw new DockerFailure(`The image ${ref} is not on this engine after the pull.`);
  const isSame = runsImage(instance, ref, now);
  const mayOffer = isSame && (await slicesKept(ctx, instance)) === 'yes';
  const isOfferWithheld = !mayOffer && withholdOffer(files.values);
  if (isSame) {
    await writeSettings(ctx, instance, files);
    await applySettings(ctx, name);
    return { id: now.id, before: null, isSwitched: false, isOfferWithheld };
  }
  const before = await imageBefore(ctx, instance, { ref: present, platform });
  await backupBeforeSwitch(ctx, instance, { image: now.id, platform }, backup);
  if (before) files.values.FOLIWAKE_PREVIOUS_IMAGE = before.exact;
  if (goingBack) writeUpdateRecord(ctx.env, { ...goingBack, isGoingBack: true });
  else if (before) {
    const to = { image: ref, imageId: now.id, platform: now.platform.filter(Boolean).join('/'), exact: exactOf(now) };
    const startedAt = new Date().toISOString();
    writeUpdateRecord(ctx.env, { instance: name, startedAt, from: before, to, isGoingBack: false });
  }
  await writeSettings(ctx, instance, files);
  await recreate(ctx, instance, before ? againOrBack(name, before.exact) : undefined);
  return { id: now.id, before, isSwitched: true, isOfferWithheld };
}

/** The new server is healthy: its caches are refreshed, the record goes, and the way back is told. */
async function finishUpdate(
  ctx: DockerContext,
  instance: Instance,
  before: RecordedImage | null,
  now: { image: string; imageId: string },
): Promise<void> {
  const { name } = instance;
  await refreshCaches(ctx, instance);
  removeUpdateRecord(ctx.env, name);
  const from = before ? `${before.image} @${short(before.imageId)}` : '(no container)';
  ctx.out(`Updated ${name}: ${from} → ${now.image} @${short(now.imageId)}. The data volume is unchanged.`);
  if (before && before.imageId !== now.imageId) ctx.out(`Roll back: ${rollbackCommand(name, before.exact)}`);
}

/** Whether `ref` asks for the image that a stopped update began from. */
async function asksForOrigin(ctx: DockerContext, name: string, ref: string, { from, to }: UpdateRecord) {
  if (ref === to.exact) return false;
  if (ref === from.exact) return true;
  const facts = await imageFacts(ctx, ref, composePlatform(ctx, await serverEnvironment(ctx, name)));
  if (!facts) return false;
  const wanted = { imageId: facts.id, platform: facts.platform.filter(Boolean).join('/') };
  return isImageOf(wanted, from) && !isImageOf(wanted, to);
}

/** The name to run a recorded image by: the wanted or the recorded one while it is that image, else the exact one. */
async function nameOf(ctx: DockerContext, { image, imageId, platform, exact }: RecordedImage, ref: string) {
  if (ref === exact) return ref;
  for (const name of [ref, image]) {
    if ((await imageFacts(ctx, name, platform))?.id === imageId) return name;
  }
  return exact;
}

/** Finishes a switch that was stopped, to the image that the server has by now, whatever its tag names today. */
async function finishInterrupted(
  ctx: DockerContext,
  instance: Instance,
  { record, runs }: Interrupted,
  ref: string,
): Promise<void> {
  const { name } = instance;
  const [now, before] = runs === 'to' ? [record.to, record.from] : [record.from, record.to];
  ctx.err(`The update of ${name} that began at ${printable(record.startedAt)} was stopped: it is finished first.`);
  const files = await filesOf(ctx, instance);
  const image = await nameOf(ctx, now, ref);
  files.values.FOLIWAKE_IMAGE = image;
  files.values.FOLIWAKE_PREVIOUS_IMAGE = before.exact;
  const isOfferWithheld = withholdOffer(files.values);
  await undoUnlessDone(ctx, name, async () => {
    const { extras, platform } = await checkedSettings(ctx, instance, files);
    await downloadMissing(ctx, [image, ...extras], platform);
    await writeSettings(ctx, instance, files);
    await applySettings(ctx, name, againOrBack(name, before.exact));
  });
  await finishUpdate(ctx, instance, before, { image, imageId: now.imageId });
  if (isOfferWithheld) tell(ctx, await offerAgain(ctx, instance, files));
}

/** One update, from its first look at the settings to its end. Tells what was done only when the image changed. */
async function updateTo(
  ctx: DockerContext,
  instance: Instance,
  request: UpdateRequest,
  goingBack: UpdateRecord | null,
): Promise<Pick<Switched, 'id' | 'isSwitched'>> {
  const files = await filesOf(ctx, instance);
  const { id, before, isSwitched, isOfferWithheld } = await undoUnlessDone(ctx, instance.name, () =>
    switchImage(ctx, instance, files, request, goingBack),
  );
  if (isSwitched) await finishUpdate(ctx, instance, before, { image: request.ref, imageId: id });
  if (isOfferWithheld) tell(ctx, await offerAgain(ctx, instance, files));
  return { id, isSwitched };
}

/** Finishes a stopped update, or takes it back when the image it began from is asked for. */
async function settleInterrupted(
  ctx: DockerContext,
  instance: Instance,
  interrupted: Interrupted,
  request: UpdateRequest,
): Promise<void> {
  const { record, runs } = interrupted;
  const isBack = runs === 'to' && (await asksForOrigin(ctx, instance.name, request.ref, record));
  if (!isBack) return finishInterrupted(ctx, instance, interrupted, request.ref);
  ctx.err(`The update of ${instance.name} that began at ${printable(record.startedAt)} was stopped: it is taken back.`);
  await updateTo(ctx, instance, { ...request, ref: await nameOf(ctx, record.from, request.ref) }, record);
}

/**
 * `update [--image REF] [--pull missing] [--no-backup]`: pull, compare; when the image changed, back up the
 * instance, recreate, then refresh every site's cached HTML. A failed pull fails; `--pull missing`
 * (explicit) uses an image already on this engine, e.g. to roll back to a local build by its id.
 *
 * An earlier update that was stopped is settled first: it is finished, or taken back when its first image is asked for.
 */
export async function runUpdate(
  ctx: DockerContext,
  given: Instance,
  image: string | undefined,
  pull: PullPolicy = 'always',
  { backup = true }: { backup?: boolean } = {},
): Promise<number> {
  const { name } = given;
  const ref = (image ?? (await filesOf(ctx, given)).values.FOLIWAKE_IMAGE) || DEFAULT_IMAGE;
  const request = { ref, pull, backup };
  const interrupted = interruptedUpdate(ctx, given);
  if (interrupted) await settleInterrupted(ctx, given, interrupted, request);
  const instance = interrupted ? await findInstance(ctx, name) : given;
  const { id, isSwitched } = await updateTo(ctx, instance, request, null);
  if (!isSwitched && !interrupted)
    ctx.out(`${name} is already up to date (${ref} @${short(id)}); its settings are applied.`);
  return 0;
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

/** `configure`: change the given settings, then recreate (the data volume stays). */
export async function runConfigure(ctx: DockerContext, instance: Instance, request: ConfigureRequest): Promise<number> {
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
  const files = await filesOf(ctx, instance);
  const values = files.values;
  const others = (await discoverInstances(ctx)).filter((other) => other.name !== instance.name);
  const used = portsInUse(others);
  if (request.bind !== undefined) values.FOLIWAKE_BIND = request.bind;
  if (request.port !== undefined) {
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
  if (request.publicOrigin !== undefined) {
    const problem = originProblem(request.publicOrigin);
    if (problem) throw new DockerUsageError(problem);
    values.FOLIWAKE_PUBLIC_ORIGIN = request.publicOrigin;
  }
  // The proxy trust follows the public address and the bind, as at install (whichever way they changed).
  const bind = values.FOLIWAKE_BIND ?? '127.0.0.1';
  if (values.FOLIWAKE_PUBLIC_ORIGIN)
    values.FOLIWAKE_TRUST_PROXY = proxyTrustOf(ctx, values.FOLIWAKE_PUBLIC_ORIGIN, bind);
  if (request.domain !== undefined) values.FOLIWAKE_DOMAIN = request.domain;
  if (request.image !== undefined) values.FOLIWAKE_IMAGE = request.image;
  if (request.traces !== undefined) await applyTraces(ctx, instance, values, request, used);
  if (request.cache !== undefined || request.cachePort !== undefined) {
    await configureCache(ctx, instance, values, request, used);
  } else if (request.traceUrlTemplate !== undefined) {
    if (values.FOLIWAKE_TRACES !== 'external') {
      throw new DockerUsageError(
        '--trace-url-template is for traces sent to your own collector (--traces external); with Jaeger the ' +
          'CLI sets it.',
      );
    }
    applyTraceUrl(values, request.traceUrlTemplate);
  }
  applySlices(instance.name, values, request);
  const isOfferWithheld = withholdOffer(values);
  await undoUnlessDone(ctx, instance.name, async () => {
    const { extras, platform } = await writeSettings(ctx, instance, files);
    await downloadMissing(ctx, [values.FOLIWAKE_IMAGE || DEFAULT_IMAGE, ...extras], platform);
    const back = `\`foliwake docker update ${instance.name} --pull missing\` goes back to the settings before.`;
    await recreate(ctx, instance, back);
  });
  const problem = isOfferWithheld ? await offerAgain(ctx, instance, files) : null;
  if (problem !== null && (request.offerSlices || request.cacheSlices)) throw new DockerFailure(problem);
  tell(ctx, problem);
  const changed = Object.entries(request)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  ctx.out(
    `Reconfigured ${instance.name} (${changed.join(', ')}); the data volume is unchanged. ` +
      `\`foliwake docker status ${instance.name}\` shows the result.`,
  );
  if (!isOfferWithheld) await finishStorage(ctx, instance.name, request);
  return 0;
}

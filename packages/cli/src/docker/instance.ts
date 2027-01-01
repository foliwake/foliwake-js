// A Foliwake instance in Docker is a Compose project whose containers, volumes and network carry
// the dev.foliwake.* labels. Docker is the source of truth: instances are found by their labels on
// the current engine (docker context / DOCKER_HOST), never by a folder or the current directory.
import type { DockerContext } from './context.js';
import { DockerFailure, DockerUsageError } from './context.js';
import { failureText, jsonLines, printable } from './runner.js';
import { COMMAND } from '../settings.js';

/** The form of an instance name: the form of a site or org id (and of FOLIWAKE_ENVIRONMENT) in the engine. */
const ID_FORM = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const LABEL = {
  instance: 'dev.foliwake.instance',
  role: 'dev.foliwake.role',
  traces: 'dev.foliwake.traces',
  cli: 'dev.foliwake.cli',
} as const;

const COMPOSE_PROJECT = 'com.docker.compose.project';
const COMPOSE_SERVICE = 'com.docker.compose.service';

/** How an instance records traces; `shared` is reserved for one Jaeger of several instances (later). */
export type TracesMode = 'none' | 'jaeger' | 'external';
export const TRACES_MODES: readonly TracesMode[] = ['none', 'jaeger', 'external'];

export const DEFAULT_INSTANCE = 'foliwake';

/** Why `name` cannot name an instance, or null. Same form as FOLIWAKE_ENVIRONMENT. */
export function instanceNameProblem(name: string): string | null {
  if (ID_FORM.test(name)) return null;
  const form = 'use 1 to 40 lowercase letters, digits and dashes, starting with a letter or digit';
  return `"${printable(name)}" cannot name an instance: ${form}.`;
}

/** The data volume of an instance, as Compose names it. */
export const dataVolume = (name: string): string => `${name}_data`;

/** Container environment values a command may show. Secret values are never kept, only whether they are set. */
export interface ShownEnv {
  publicOrigin: string | null;
  ownerEmail: string | null;
  domain: string | null;
  storageEndpoint: string | null;
  otlpEndpoint: string | null;
  storageKeySet: boolean;
  otlpHeadersSet: boolean;
  /** The size of Varnish's storage for slices of large indexed files; null: it has none. */
  slicesSize: string | null;
  /** Readers are told that slices exist. */
  offersSlices: boolean;
}

export interface PublishedPort {
  host: string;
  port: number;
  containerPort: number;
}

export interface ContainerInfo {
  id: string;
  name: string;
  service: string;
  role: string;
  state: string;
  health: string | null;
  startedAt: string | null;
  image: string;
  imageId: string;
  /** The platform it runs on, where the id of an image can stand for several; `''`: the id says it. */
  platform: string;
  ports: PublishedPort[];
  traces: string | null;
  cli: string | null;
  env: ShownEnv;
}

export interface VolumeInfo {
  name: string;
  role: string | null;
}

export interface Instance {
  name: string;
  containers: ContainerInfo[];
  volumes: VolumeInfo[];
}

/** All containers of a service: an update that was stopped leaves the old one and the new one. */
export const containersOf = (instance: Instance, role: string): ContainerInfo[] =>
  instance.containers.filter((container) => container.role === role);

/** The container of a service of an instance (`foliwake` or `jaeger`); of several the one that runs, or ran last. */
export function containerOf(instance: Instance, role: string): ContainerInfo | undefined {
  const [first, ...others] = containersOf(instance, role);
  // Docker's times sort as text; a container that never ran has the year 1.
  const rank = ({ state, startedAt }: ContainerInfo): string => `${state === 'running' ? 1 : 0} ${startedAt ?? ''}`;
  return others.reduce((best, each) => (best && rank(each) > rank(best) ? each : best), first);
}

/** Only the shown values out of a container's `KEY=value` environment; the rest is dropped here. */
export function shownEnv(entries: readonly string[]): ShownEnv {
  const value = (key: string): string | null => {
    const entry = entries.find((line) => line.startsWith(`${key}=`));
    const text = entry === undefined ? '' : entry.slice(key.length + 1);
    return text === '' ? null : text;
  };
  return {
    publicOrigin: value('FOLIWAKE_PUBLIC_ORIGIN'),
    ownerEmail: value('FOLIWAKE_OWNER_EMAIL'),
    domain: value('FOLIWAKE_DOMAIN'),
    storageEndpoint: value('FOLIWAKE_STORAGE_ENDPOINT'),
    otlpEndpoint: value('OTEL_EXPORTER_OTLP_ENDPOINT'),
    storageKeySet: value('FOLIWAKE_STORAGE_SECRET_ACCESS_KEY') !== null,
    otlpHeadersSet: value('OTEL_EXPORTER_OTLP_HEADERS') !== null,
    slicesSize: value('VARNISH_SLICES_SIZE'),
    offersSlices: value('FOLIWAKE_SLICES') !== null,
  };
}

interface ManifestPlatform {
  os: string;
  architecture: string;
  variant?: string;
}

interface InspectedContainer {
  Id: string;
  Name: string;
  Image: string;
  Config: { Image: string; Labels: Record<string, string> | null; Env: string[] | null };
  State: { Status: string; StartedAt?: string; Health?: { Status: string } };
  /** From engines that keep an image for several platforms under one id (API 1.48 and later). */
  ImageManifestDescriptor?: { platform?: ManifestPlatform };
  NetworkSettings?: { Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null> | null };
}

const platformText = (platform: ManifestPlatform | undefined): string =>
  platform ? [platform.os, platform.architecture, platform.variant].filter(Boolean).join('/') : '';

/** The published ports of `docker inspect` (`8080/tcp` → host address and port). */
export function publishedPorts(ports: InspectedContainer['NetworkSettings']): PublishedPort[] {
  const result: PublishedPort[] = [];
  for (const [key, bindings] of Object.entries(ports?.Ports ?? {})) {
    for (const binding of bindings ?? [])
      result.push({ host: binding.HostIp, port: Number(binding.HostPort), containerPort: Number.parseInt(key, 10) });
  }
  return result;
}

export function containerInfo(raw: InspectedContainer): ContainerInfo {
  const labels = raw.Config.Labels ?? {};
  return {
    id: raw.Id,
    name: raw.Name.replace(/^\//, ''),
    service: labels[COMPOSE_SERVICE] ?? '',
    role: labels[LABEL.role] ?? '',
    state: raw.State.Status,
    health: raw.State.Health?.Status ?? null,
    startedAt: raw.State.StartedAt ?? null,
    image: raw.Config.Image,
    imageId: raw.Image,
    platform: platformText(raw.ImageManifestDescriptor?.platform),
    ports: publishedPorts(raw.NetworkSettings),
    traces: labels[LABEL.traces] ?? null,
    cli: labels[LABEL.cli] ?? null,
    env: shownEnv(raw.Config.Env ?? []),
  };
}

async function inspect<T>(ctx: DockerContext, kind: 'container' | 'volume', ids: string[]): Promise<T[]> {
  if (!ids.length) return [];
  const result = await ctx.docker.run([kind, 'inspect', ...ids]);
  if (result.code !== 0) throw new DockerFailure(`docker ${kind} inspect failed: ${failureText(result)}`);
  return JSON.parse(result.stdout) as T[];
}

interface InspectedVolume {
  Name: string;
  Labels: Record<string, string> | null;
}

/** Every instance on this engine, by its labels: containers and volumes (volumes alone: "data only"). */
export async function discoverInstances(ctx: DockerContext, only?: string): Promise<Instance[]> {
  const filter = only === undefined ? LABEL.instance : `${LABEL.instance}=${only}`;
  const ps = await ctx.docker.run(['ps', '-a', '--filter', `label=${filter}`, '--format', 'json']);
  if (ps.code !== 0) throw new DockerFailure(`docker ps failed: ${failureText(ps)}`);
  const ids = jsonLines<{ ID: string }>(ps.stdout).map((row) => row.ID);
  const containers = await inspect<InspectedContainer>(ctx, 'container', ids);
  const vols = await ctx.docker.run(['volume', 'ls', '--filter', `label=${filter}`, '--format', 'json']);
  if (vols.code !== 0) throw new DockerFailure(`docker volume ls failed: ${failureText(vols)}`);
  const volumeNames = jsonLines<{ Name: string }>(vols.stdout).map((row) => row.Name);
  const volumes = await inspect<InspectedVolume>(ctx, 'volume', volumeNames);
  return groupByInstance(ctx, containers, volumes);
}

/**
 * Containers and volumes grouped by their instance label. A label that is not an instance name is
 * skipped and reported once: the name becomes a settings folder path and a Compose project, and
 * anyone who can reach the engine can set a label (`../..` would point `remove` outside the folder).
 */
function groupByInstance(ctx: DockerContext, containers: InspectedContainer[], volumes: InspectedVolume[]): Instance[] {
  const byName = new Map<string, Instance>();
  const skipped = new Set<string>();
  const instanceOf = (name: string | undefined): Instance | null => {
    if (!name) return null;
    if (instanceNameProblem(name)) {
      skipped.add(name);
      return null;
    }
    let instance = byName.get(name);
    if (!instance) byName.set(name, (instance = { name, containers: [], volumes: [] }));
    return instance;
  };
  for (const raw of containers) instanceOf(raw.Config.Labels?.[LABEL.instance])?.containers.push(containerInfo(raw));
  for (const raw of volumes) {
    instanceOf(raw.Labels?.[LABEL.instance])?.volumes.push({ name: raw.Name, role: raw.Labels?.[LABEL.role] ?? null });
  }
  for (const label of skipped) {
    const what = `containers and volumes labelled ${LABEL.instance}="${printable(label)}"`;
    ctx.err(`Skipped ${what}: not an instance name; they are left as they are.`);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Every name Compose gives the resources of instance `name` (template services, volumes, network). */
export function resourceNames(name: string): { containers: string[]; volumes: string[]; networks: string[] } {
  return {
    containers: [`${name}-foliwake-1`, `${name}-jaeger-1`],
    volumes: [dataVolume(name), `${name}_jaeger-data`],
    networks: [`${name}_default`],
  };
}

interface ListedResource {
  Name?: string;
  Names?: string;
  Labels?: string;
}

async function listed(ctx: DockerContext, args: string[]): Promise<ListedResource[]> {
  const result = await ctx.docker.run([...args, '--format', 'json']);
  if (result.code !== 0) throw new DockerFailure(`docker ${args.join(' ')} failed: ${failureText(result)}`);
  return jsonLines<ListedResource>(result.stdout);
}

/**
 * What on this engine would collide with instance `name` and is not that instance: a container,
 * volume or network with one of the names Compose would give it, or anything of Compose project
 * `name`, without the instance label. Null when there is none. Such resources are never touched:
 * `install` refuses the name and `configure` refuses to add Jaeger (Compose would only warn and
 * then use a foreign volume).
 */
export async function foreignUse(ctx: DockerContext, name: string): Promise<string | null> {
  const ours = (row: ListedResource) => (row.Labels ?? '').split(',').includes(`${LABEL.instance}=${name}`);
  const ofProject = (row: ListedResource) => (row.Labels ?? '').split(',').includes(`${COMPOSE_PROJECT}=${name}`);
  const names = resourceNames(name);
  const containers = await listed(ctx, ['ps', '-a']);
  const container = containers.find(
    (row) => (ofProject(row) || names.containers.includes(row.Names ?? '')) && !ours(row),
  );
  if (container) return `container ${container.Names}`;
  const volumes = await listed(ctx, ['volume', 'ls']);
  const volume = volumes.find((row) => (ofProject(row) || names.volumes.includes(row.Name ?? '')) && !ours(row));
  if (volume) return `volume ${volume.Name}`;
  const networks = await listed(ctx, ['network', 'ls']);
  const network = networks.find((row) => (ofProject(row) || names.networks.includes(row.Name ?? '')) && !ours(row));
  return network ? `network ${network.Name}` : null;
}

export interface ChooseOptions {
  /** Also instances of which only the data volume is there. */
  allowDataOnly?: boolean;
  /** Also those that have no containers yet, but settings on this computer (`docker restore`). */
  allowRestored?: boolean;
}

/** Instance `name` as Docker has it; without containers and volumes when nothing of it is there. */
export async function findInstance(ctx: DockerContext, name: string): Promise<Instance> {
  const found = (await discoverInstances(ctx, name)).find((instance) => instance.name === name);
  return found ?? { name, containers: [], volumes: [] };
}

/** The instance a command acts on: the named one, the only one, or the one chosen in a terminal. */
export async function chooseInstance(
  ctx: DockerContext,
  name: string | undefined,
  { allowDataOnly = false, allowRestored = false }: ChooseOptions = {},
): Promise<Instance> {
  if (name !== undefined) {
    const problem = instanceNameProblem(name);
    if (problem) throw new DockerUsageError(problem);
  }
  const { hasSettings } = await import('./settings-files.js');
  const isRestored = (instance: Instance): boolean => allowRestored && hasSettings(ctx.env, instance.name);
  const all = (await discoverInstances(ctx, name)).filter(
    (instance) => allowDataOnly || instance.containers.length > 0 || isRestored(instance),
  );
  if (name !== undefined) {
    const found = all.find((instance) => instance.name === name);
    if (!found)
      throw new DockerUsageError(
        `There is no Foliwake instance "${name}" on this Docker engine. \`${COMMAND} docker list\` shows them.`,
      );
    return found;
  }
  if (all.length === 1) return all[0];
  if (all.length === 0)
    throw new DockerUsageError(
      `There is no Foliwake instance on this Docker engine. Create one with \`${COMMAND} docker install\`.`,
    );
  if (!ctx.interactive)
    throw new DockerUsageError(
      `There are several Foliwake instances (${all.map((instance) => instance.name).join(', ')}); name one.`,
    );
  const { askerOf } = await import('./asker.js');
  const picked = await askerOf(ctx).select(
    'Which instance?',
    all.map((instance) => ({ value: instance.name, label: instance.name })),
    all[0].name,
  );
  return all.find((instance) => instance.name === picked) as Instance;
}

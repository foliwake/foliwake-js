// How this copy of @foliwake/cli was installed, told from where its package folder is (no process is run).
// A global install needs positive evidence: the folder must be the global folder of npm, pnpm, Yarn or Bun as
// this computer has it (from the running Node.js, the managers' environment variables and their default places).
// pnpm 11 keeps global packages in its shared store by default: such a copy counts as global when a link of pnpm's
// global folder resolves to it, and as `pnpm-store` (qualified advice) when it is only seen to be in that store.
// Otherwise: a one-off run (npx, pnpm dlx, bunx, yarn dlx), a dependency of a project whose package.json is
// found, or unknown (a checkout of the repository, a link, any other layout), which `foliwake update` only advises.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PACKAGE_NAME } from './npm-latest.js';

export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export type Runner = 'npx' | 'pnpm dlx' | 'bunx' | 'yarn dlx';

/** Where a project lists @foliwake/cli; null when its package.json does not list it. */
export type DependencyField = 'dependencies' | 'devDependencies';

export type InstallMethod =
  /** `folder`: the manager's global node_modules (for npm, where `@foliwake/cli` is read again after an update). */
  | { kind: 'global'; manager: Manager; folder: string }
  | { kind: 'project'; manager: Manager; project: string; field: DependencyField | null }
  | { kind: 'one-off'; runner: Runner }
  /** In pnpm's shared store (`<store>/v<n>/links/…`), with no global link of pnpm found to it. */
  | { kind: 'pnpm-store' }
  | { kind: 'unknown' };

/**
 * A global place of a package manager. For npm, Yarn and Bun `root` is its global node_modules. For pnpm it is
 * `<pnpm home>/global`, whose node_modules is in a numbered folder (`global/5/node_modules`).
 */
export interface GlobalPlace {
  manager: Manager;
  root: string;
}

/** What the classification reads; injected by tests. */
export interface InstallPlaces {
  globals: readonly GlobalPlace[];
  exists(file: string): boolean;
  /** A JSON file, or undefined when it cannot be read. */
  readJson(file: string): unknown;
  /** The names in a folder; empty when it cannot be read. */
  list(folder: string): string[];
  /** The real path of a file (through its links); null when it cannot be resolved. */
  realpath(file: string): string | null;
  /** Windows: paths compare without case. */
  caseInsensitive: boolean;
}

const PACKAGE_TAIL = `/node_modules/${PACKAGE_NAME}`;

/** Path parts that mark a one-off run, checked first: their folders hold a node_modules of their own. */
const ONE_OFF_MARKS: ReadonlyArray<readonly [RegExp, Runner]> = [
  [/\/_npx\//, 'npx'],
  [/\/pnpm\/dlx\//i, 'pnpm dlx'],
  [/\/bunx-/, 'bunx'],
  [/\/dlx-\d+\//, 'yarn dlx'],
];

/**
 * Below `<pnpm home>/global`: `<n>/node_modules/@foliwake/cli` (pnpm up to 10), or `v<n>/<hash>/node_modules/…`
 * (pnpm 11, one folder per global package), or the copy in pnpm's `.pnpm` folder there. pnpm global installs only
 * get advice (update-plan.ts). A copy in pnpm 11's shared store, outside this folder: linkedPnpmInstall.
 */
const PNPM_GLOBAL_TAIL = new RegExp(
  [
    String.raw`^(\d+|v\d+/[^/]+)/`,
    String.raw`(?:node_modules/@foliwake/cli`,
    String.raw`|(?:node_modules/)?\.pnpm/@foliwake\+cli@[^/]+/node_modules/@foliwake/cli)$`,
  ].join(''),
);

/** The lockfiles that name a project's package manager, in the order they are looked for. */
const LOCKFILES: ReadonlyArray<readonly [string, Manager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
];

export const slashed = (folder: string): string => folder.replaceAll('\\', '/').replace(/\/+$/, '');

const keyOf = (folder: string, places: InstallPlaces): string =>
  places.caseInsensitive ? slashed(folder).toLowerCase() : slashed(folder);

/** The rest of `dir` below `root`, or null when it is not below it. */
function below(dir: string, root: string, places: InstallPlaces): string | null {
  const prefix = `${keyOf(root, places)}/`;
  return keyOf(dir, places).startsWith(prefix) ? slashed(dir).slice(prefix.length) : null;
}

function oneOffRunner(dir: string): Runner | null {
  return ONE_OFF_MARKS.find(([mark]) => mark.test(dir))?.[1] ?? null;
}

/** The manager's global node_modules that holds `dir` as its own @foliwake/cli; null when it does not. */
function globalFolderOf(dir: string, place: GlobalPlace, places: InstallPlaces): string | null {
  const rest = below(dir, place.root, places);
  if (rest === null) return null;
  const root = slashed(place.root);
  const tail = places.caseInsensitive ? rest.toLowerCase() : rest;
  if (place.manager !== 'pnpm') return tail === PACKAGE_NAME ? root : null;
  const match = PNPM_GLOBAL_TAIL.exec(tail);
  return match ? `${root}/${match[1]}/node_modules` : null;
}

function globalInstall(dir: string, places: InstallPlaces): InstallMethod | null {
  for (const place of places.globals) {
    const folder = globalFolderOf(dir, place, places);
    if (folder !== null) return { kind: 'global', manager: place.manager, folder };
  }
  return null;
}

/** The global node_modules folders below `<pnpm home>/global`: `<n>/node_modules` and `v<n>/<hash>/node_modules`. */
function pnpmGlobalFolders(root: string, places: InstallPlaces): string[] {
  const base = slashed(root);
  return places.list(root).flatMap((name) => {
    if (/^\d+$/.test(name)) return [`${base}/${name}/node_modules`];
    if (!/^v\d+$/.test(name)) return [];
    return places.list(`${base}/${name}`).map((hash) => `${base}/${name}/${hash}/node_modules`);
  });
}

/** A pnpm global install whose `@foliwake/cli` link resolves to `dir`, a copy in pnpm 11's shared store. */
function linkedPnpmInstall(dir: string, places: InstallPlaces): InstallMethod | null {
  const target = keyOf(dir, places);
  for (const place of places.globals.filter(({ manager }) => manager === 'pnpm')) {
    const folder = pnpmGlobalFolders(place.root, places).find((candidate) => {
      const real = places.realpath(`${candidate}/${PACKAGE_NAME}`);
      return real !== null && keyOf(real, places) === target;
    });
    if (folder) return { kind: 'global', manager: 'pnpm', folder };
  }
  return null;
}

/** A copy in pnpm's shared store: `…/v<n>/links/…/node_modules/@foliwake/cli`. */
const PNPM_STORE_COPY = /\/v\d+\/links\/.*\/node_modules\/@foliwake\/cli$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function lists(manifest: Record<string, unknown>, field: DependencyField): boolean {
  const dependencies = manifest[field];
  return isObject(dependencies) && Object.hasOwn(dependencies, PACKAGE_NAME);
}

function fieldOf(manifest: Record<string, unknown>): DependencyField | null {
  if (lists(manifest, 'dependencies')) return 'dependencies';
  return lists(manifest, 'devDependencies') ? 'devDependencies' : null;
}

/** The folders from `project` (slashed, absolute) up to the root of its disk. */
function upwards(project: string): string[] {
  const parts = project.split('/');
  return parts.map((_, index) => parts.slice(0, parts.length - index).join('/') || '/');
}

const fileIn = (folder: string, name: string): string => (folder.endsWith('/') ? folder + name : `${folder}/${name}`);

/** The manager of the nearest lockfile (a workspace has its lockfile at its root); npm when there is none. */
function projectManager(project: string, places: InstallPlaces): Manager {
  for (const folder of upwards(project)) {
    const found = LOCKFILES.find(([lockfile]) => places.exists(fileIn(folder, lockfile)));
    if (found) return found[1];
  }
  return 'npm';
}

function projectInstall(dir: string, places: InstallPlaces): InstallMethod {
  const tail = dir.lastIndexOf(PACKAGE_TAIL);
  if (tail === -1 || tail + PACKAGE_TAIL.length !== dir.length) return { kind: 'unknown' };
  const project = dir.slice(0, dir.indexOf('/node_modules/'));
  const manifest = places.readJson(`${project}/package.json`);
  if (!isObject(manifest)) return { kind: 'unknown' };
  return { kind: 'project', manager: projectManager(project, places), project, field: fieldOf(manifest) };
}

/** The install method of the package in `packageDir` (its real path). */
export function installMethodOf(packageDir: string, places: InstallPlaces): InstallMethod {
  const dir = slashed(packageDir);
  const runner = oneOffRunner(dir);
  if (runner) return { kind: 'one-off', runner };
  const global = globalInstall(dir, places);
  if (global) return global;
  // Only a copy in the shared store is looked for among pnpm's global links: a project's own copy stays the
  // project's, even when a global link also resolves to it.
  if (!PNPM_STORE_COPY.test(places.caseInsensitive ? dir.toLowerCase() : dir)) return projectInstall(dir, places);
  return linkedPnpmInstall(dir, places) ?? { kind: 'pnpm-store' };
}

/** Where a computer keeps things; the running process's by default. */
export interface Surroundings {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  execPath: string;
  home: string;
}

const ownSurroundings = (): Surroundings => ({
  env: process.env,
  platform: process.platform,
  execPath: process.execPath,
  home: os.homedir(),
});

const present = (values: ReadonlyArray<string | undefined>): string[] =>
  values.filter((value): value is string => typeof value === 'string' && value !== '');

/** The path functions of the system the places are for (not always the one this runs on: tests). */
const pathsOf = (platform: NodeJS.Platform): path.PlatformPath => (platform === 'win32' ? path.win32 : path.posix);

/** npm's global node_modules: `<prefix>/lib/node_modules`, on Windows `<prefix>/node_modules`. */
function npmRoots({ env, platform, execPath }: Surroundings): string[] {
  const win = platform === 'win32';
  const path = pathsOf(platform);
  const nodeDir = path.dirname(execPath);
  const defaults = win ? [nodeDir, env.APPDATA && path.join(env.APPDATA, 'npm')] : [path.dirname(nodeDir)];
  const prefixes = present([env.npm_config_prefix, env.NPM_CONFIG_PREFIX, ...defaults]);
  return prefixes.map((prefix) => (win ? path.join(prefix, 'node_modules') : path.join(prefix, 'lib', 'node_modules')));
}

/** pnpm's home (`PNPM_HOME`, else its default for the platform), with `global` below it. */
function pnpmRoots({ env, platform, home }: Surroundings): string[] {
  const path = pathsOf(platform);
  const dataHome = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const byPlatform: Partial<Record<NodeJS.Platform, string | undefined>> = {
    darwin: path.join(home, 'Library', 'pnpm'),
    win32: env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'pnpm'),
  };
  const homes = present([env.PNPM_HOME, byPlatform[platform] ?? path.join(dataHome, 'pnpm')]);
  return homes.map((pnpmHome) => path.join(pnpmHome, 'global'));
}

/** Yarn 1's global node_modules. */
function yarnRoots({ env, platform, home }: Surroundings): string[] {
  const path = pathsOf(platform);
  const configHome = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const local = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Yarn', 'Data');
  return present([path.join(configHome, 'yarn'), local]).map((base) => path.join(base, 'global', 'node_modules'));
}

/** Bun's global node_modules (`BUN_INSTALL`, else `~/.bun`). */
function bunRoots({ env, platform, home }: Surroundings): string[] {
  const path = pathsOf(platform);
  return [path.join(env.BUN_INSTALL || path.join(home, '.bun'), 'install', 'global', 'node_modules')];
}

function realOrSame(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/** The global places of the four managers on this computer, as real paths where they exist. */
export function globalPlaces(surroundings: Surroundings = ownSurroundings()): GlobalPlace[] {
  const byManager: Array<[Manager, string[]]> = [
    ['npm', npmRoots(surroundings)],
    ['pnpm', pnpmRoots(surroundings)],
    ['yarn', yarnRoots(surroundings)],
    ['bun', bunRoots(surroundings)],
  ];
  return byManager.flatMap(([manager, roots]) => roots.map((root) => ({ manager, root: realOrSame(root) })));
}

function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function listFolder(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

function realpathOrNull(file: string): string | null {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

/** The places of this computer. */
export const ownPlaces = (): InstallPlaces => ({
  globals: globalPlaces(),
  exists: existsSync,
  readJson: readJsonFile,
  list: listFolder,
  realpath: realpathOrNull,
  caseInsensitive: process.platform === 'win32',
});

/** The real path of this package's folder (dist/update/ is two levels below it). */
export function ownPackageDir(): string {
  return realOrSame(path.resolve(fileURLToPath(new URL('../..', import.meta.url))));
}

/**
 * Whether `npx foliwake` in `cwd` runs the package in `packageDir`: npx takes the command of the project it is in, and
 * the package is a dependency there.
 */
export function isOfProject(packageDir: string, cwd: string, places: Pick<InstallPlaces, 'exists'>): boolean {
  const dir = slashed(packageDir);
  return upwards(slashed(cwd)).some((folder) => {
    const modules = fileIn(folder, 'node_modules');
    return dir.startsWith(`${modules}/`) && places.exists(`${modules}/.bin/foliwake`);
  });
}

/** What the running CLI needs in front of its name; null when it is a command of this computer. */
export function ownRunner(cwd: string = process.cwd()): Runner | null {
  const dir = ownPackageDir();
  return oneOffRunner(slashed(dir)) ?? (isOfProject(dir, realOrSame(cwd), { exists: existsSync }) ? 'npx' : null);
}

/** The install method of the running CLI. */
export const ownInstallMethod = (): InstallMethod => installMethodOf(ownPackageDir(), ownPlaces());

/** One word for `--json` and the texts: npm-global, pnpm-project, npx, unknown… */
export function methodName(method: InstallMethod): string {
  if (method.kind === 'one-off') return method.runner.replace(' ', '-');
  if (method.kind === 'unknown' || method.kind === 'pnpm-store') return method.kind;
  return `${method.manager}-${method.kind}`;
}

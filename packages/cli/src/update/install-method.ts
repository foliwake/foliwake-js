// How this copy of @foliwake/cli was installed, told from where its package folder is (no process is run):
// a global install of npm, pnpm, Yarn or Bun, a dependency of a project, a one-off run (npx, pnpm dlx, bunx,
// yarn dlx), or something else (a checkout of the repository, an unusual layout).
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PACKAGE_NAME } from './npm-latest.js';

export type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export type Runner = 'npx' | 'pnpm dlx' | 'bunx' | 'yarn dlx';

export type InstallMethod =
  | { kind: 'global'; manager: Manager; folder: string }
  | { kind: 'project'; manager: Manager; project: string }
  | { kind: 'one-off'; runner: Runner }
  | { kind: 'unknown' };

const PACKAGE_TAIL = `/node_modules/${PACKAGE_NAME}`;

/** Path parts that mark a one-off run, checked first: their folders hold a node_modules of their own. */
const ONE_OFF_MARKS: ReadonlyArray<readonly [RegExp, Runner]> = [
  [/\/_npx\//, 'npx'],
  [/\/pnpm\/dlx\//i, 'pnpm dlx'],
  [/\/bunx-/, 'bunx'],
  [/\/dlx-\d+\//, 'yarn dlx'],
];

/** Path parts of the global folders of pnpm, Yarn and Bun. */
const GLOBAL_MARKS: ReadonlyArray<readonly [RegExp, Manager]> = [
  [/\/pnpm\/global\//i, 'pnpm'],
  [/\/yarn\/(data\/)?global\//i, 'yarn'],
  [/\/\.bun\/install\/global\//, 'bun'],
];

/** npm's global folder: `<prefix>/lib/node_modules`, or `<prefix>/node_modules` with an `npm` prefix on Windows. */
const NPM_GLOBAL_FOLDER = /(\/lib|\/npm)\/node_modules$/i;

/** The lockfiles that name a project's package manager, in the order they are looked for. */
const LOCKFILES: ReadonlyArray<readonly [string, Manager]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
];

const slashed = (folder: string): string => folder.replaceAll('\\', '/');

function oneOffRunner(packageDir: string): Runner | null {
  return ONE_OFF_MARKS.find(([mark]) => mark.test(packageDir))?.[1] ?? null;
}

function globalManager(packageDir: string): Manager | null {
  return GLOBAL_MARKS.find(([mark]) => mark.test(packageDir))?.[1] ?? null;
}

function projectManager(project: string, exists: (file: string) => boolean): Manager {
  return LOCKFILES.find(([lockfile]) => exists(path.join(project, lockfile)))?.[1] ?? 'npm';
}

/**
 * The install method of the package in `packageDir` (its real path). `exists` tells whether a file exists
 * (the project's lockfile); injected by tests.
 */
export function installMethodOf(packageDir: string, exists: (file: string) => boolean = existsSync): InstallMethod {
  const dir = slashed(packageDir);
  const runner = oneOffRunner(dir);
  if (runner) return { kind: 'one-off', runner };
  const tail = dir.lastIndexOf(PACKAGE_TAIL);
  if (tail === -1 || tail + PACKAGE_TAIL.length !== dir.length) return { kind: 'unknown' };
  const folder = dir.slice(0, tail + '/node_modules'.length);
  const manager = globalManager(dir);
  if (manager) return { kind: 'global', manager, folder };
  const firstModules = dir.indexOf('/node_modules/');
  if (firstModules === tail && NPM_GLOBAL_FOLDER.test(folder)) return { kind: 'global', manager: 'npm', folder };
  const project = dir.slice(0, firstModules);
  return { kind: 'project', manager: projectManager(project, exists), project };
}

/** The real path of this package's folder (dist/update/ is two levels below it). */
export function ownPackageDir(): string {
  const dir = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** The install method of the running CLI. */
export const ownInstallMethod = (): InstallMethod => installMethodOf(ownPackageDir());

/** One word for `--json` and the texts: npm-global, pnpm-project, npx, unknown… */
export function methodName(method: InstallMethod): string {
  if (method.kind === 'one-off') return method.runner.replace(' ', '-');
  if (method.kind === 'unknown') return 'unknown';
  return `${method.manager}-${method.kind}`;
}

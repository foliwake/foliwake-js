// What the local check of a project must see before it runs in a container: which site of `foliwake.config.json` the
// engine will check, and that each of its folders is there, inside the project. The engine says nothing about a content
// folder that is missing in the container, so whatever cannot be confirmed here is refused.
import { lstatSync, readlinkSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { DockerUsageError } from '../docker/context.js';
import { PROJECT_FILE } from '../project-folder.js';

/** The id the engine gives a local site that names none. */
const DEFAULT_SITE_ID = 'site';
/** Links in a row before they count as a loop. */
const MAX_LINKS = 40;

interface LocalSource {
  id?: unknown;
  plugin?: unknown;
  enabled?: unknown;
  settings?: { root?: unknown };
}

interface LocalSite {
  id?: unknown;
  code?: { root?: unknown };
  sources?: LocalSource[];
}

interface LocalFolder {
  name: string;
  root: string;
}

/** The sites of the project file; null when it cannot be read: the engine then says what is wrong with it. */
async function localSites(cwd: string): Promise<LocalSite[] | null> {
  try {
    const { sites } = JSON.parse(await readFile(path.join(cwd, PROJECT_FILE), 'utf8')) as { sites?: LocalSite[] };
    return Array.isArray(sites) ? sites.filter((site) => site !== null && typeof site === 'object') : null;
  } catch {
    return null;
  }
}

const idOf = (site: LocalSite): unknown => site.id ?? DEFAULT_SITE_ID;

/** The site a command line means, as the engine reads it: `--input` overrides the other flags. */
export function effectiveSite(flags: { site: string | undefined; input: string | undefined }): string | undefined {
  if (flags.input === undefined) return flags.site;
  let input: unknown;
  try {
    input = JSON.parse(flags.input);
  } catch {
    throw new DockerUsageError('--input is not valid JSON.');
  }
  const site = (input as { site?: unknown } | null)?.site;
  if (typeof site !== 'string') throw new DockerUsageError('--input names no site: {"site": "…", "input": …}.');
  return site;
}

/** The sites whose folders are checked: the one meant, or the only one. Never none without a word. */
function checkedSites(sites: readonly LocalSite[], site: string | undefined): LocalSite[] {
  if (site === undefined && sites.length === 1) return [...sites];
  const ids = sites.map((each) => String(idOf(each))).join(', ');
  if (site === undefined) throw new DockerUsageError(`${PROJECT_FILE} has the sites ${ids}: choose one with --site.`);
  const meant = sites.filter((each) => idOf(each) === site);
  if (meant.length === 0) throw new DockerUsageError(`${PROJECT_FILE} has no site ${site}; it has: ${ids}.`);
  return meant;
}

function foldersOf(site: LocalSite): LocalFolder[] {
  const sources = Array.isArray(site.sources) ? site.sources : [];
  const local = sources.filter((source) => source?.plugin === 'local-markdown' && source.enabled !== false);
  const folders = local.map((source) => ({ name: `source ${String(source.id)}`, root: source.settings?.root }));
  const all = [{ name: 'code', root: site.code?.root }, ...folders];
  return all.filter((folder): folder is LocalFolder => typeof folder.root === 'string');
}

/** The names below `cwd` that lead to `target`, or null when it is outside. */
function namesInside(cwd: string, target: string): string[] | null {
  const relative = path.relative(cwd, target);
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return null;
  return relative === '' ? [] : relative.split(path.sep);
}

/**
 * Whether a path leads through symbolic links that the container cannot follow: one that leaves the project at any
 * step, or any link where the folder has another path in the container.
 */
function linkProblem(cwd: string, names: readonly string[], samePath: boolean): string | null {
  let at = cwd;
  let links = 0;
  const left = [...names];
  for (let name = left.shift(); name !== undefined; name = left.shift()) {
    at = path.join(at, name);
    const info = lstatSync(at, { throwIfNoEntry: false });
    if (!info) return 'which does not exist';
    if (!info.isSymbolicLink()) continue;
    links += 1;
    const target = namesInside(cwd, path.resolve(path.dirname(at), readlinkSync(at)));
    if (target === null || !samePath || links > MAX_LINKS)
      return `through the symbolic link ${path.relative(cwd, at)}, which the container cannot follow`;
    left.unshift(...target);
    at = cwd;
  }
  return statSync(at).isDirectory() ? null : 'which is not a folder';
}

function folderProblem(cwd: string, { name, root }: LocalFolder, samePath: boolean): string | null {
  const names = namesInside(cwd, path.resolve(cwd, root));
  const problem = names === null ? 'outside this folder' : linkProblem(cwd, names, samePath);
  return problem && `${name} reads ${root}, ${problem}`;
}

/** Refuses a check that would not read every folder of the site; `samePath`: the folder has its own path inside. */
export async function refuseUnseenFolders(cwd: string, site: string | undefined, samePath: boolean): Promise<void> {
  const sites = await localSites(cwd);
  if (sites === null) return;
  const folders = checkedSites(sites, site).flatMap(foldersOf);
  const problems = folders.flatMap((folder) => folderProblem(cwd, folder, samePath) ?? []);
  if (problems.length === 0) return;
  const lines = problems.map((problem) => `  ${problem}`);
  const why = 'The engine checks this folder in Docker and sees nothing outside it, so these pages would not be read:';
  const fix = `Correct ${PROJECT_FILE}, or move the folder into the project.`;
  throw new DockerUsageError([why, ...lines, fix].join('\n'));
}

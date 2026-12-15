// What the local check of a project must see before it runs in a container: which site of `foliwake.config.json` the
// engine will check, and that each of its folders is there, inside the project. The engine says nothing about a content
// folder that is missing in the container, so whatever cannot be confirmed here is refused.
import { access, constants, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { DockerUsageError } from '../docker/context.js';
import { PROJECT_FILE } from '../project-folder.js';

/** The id the engine gives a local site that names none. */
const DEFAULT_SITE_ID = 'site';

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

/** Whether `target` is `folder` or below it. */
function isInside(folder: string, target: string): boolean {
  const relative = path.relative(folder, target);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
}

/** Where the file system itself ends up for a path, or why it ends nowhere that can be read. */
async function resolved(target: string): Promise<{ real: string } | { reason: string }> {
  try {
    const real = await realpath(target);
    if (!(await stat(real)).isDirectory()) return { reason: 'which is not a folder' };
    await access(real, constants.R_OK | constants.X_OK); // to list its names, and to open what they name
    return { real };
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    return { reason: code === 'ENOENT' ? 'which does not exist' : `which cannot be read (${code ?? message})` };
  }
}

/**
 * Why the container would not read a folder of the project, or null. A folder whose real path is another one is refused
 * also when it ends inside: a symbolic link on the way can leave the project and come back, and the container has
 * nothing of what lies between (nor another letter case of a name, which this computer may accept).
 */
async function folderProblem(cwd: string, { name, root }: LocalFolder): Promise<string | null> {
  const at = `${name} reads ${root}`;
  const target = path.resolve(cwd, root);
  if (!isInside(cwd, target)) return `${at}, outside this folder`;
  const found = await resolved(target);
  if ('reason' in found) return `${at}, ${found.reason}`;
  if (!isInside(cwd, found.real)) return `${at}, which a symbolic link leads outside this folder`;
  if (path.relative(cwd, found.real) !== path.relative(cwd, target))
    return `${at}, whose real path is ${path.relative(cwd, found.real) || '.'}: name that one`;
  return null;
}

/** Refuses a check that would not read every folder of the site. */
export async function refuseUnseenFolders(cwd: string, site: string | undefined): Promise<void> {
  const sites = await localSites(cwd);
  if (sites === null) return;
  const project = await realpath(cwd);
  const folders = checkedSites(sites, site).flatMap(foldersOf);
  const found = await Promise.all(folders.map((folder) => folderProblem(project, folder)));
  const problems = found.filter((problem) => problem !== null);
  if (problems.length === 0) return;
  const lines = problems.map((problem) => `  ${problem}`);
  const why = 'The engine checks this folder in Docker and sees nothing outside it, so these pages would not be read:';
  const fix = `Correct ${PROJECT_FILE}, or move the folder into the project.`;
  throw new DockerUsageError([why, ...lines, fix].join('\n'));
}

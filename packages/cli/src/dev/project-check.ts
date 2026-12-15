// `foliwake page check` of the project in this folder, without the engine on this computer: the engine's own
// `page check` in a throwaway container of the image `dev` runs in (container.ts), with this folder mounted and no
// network. The container sees this folder only, and the engine says nothing about a content folder that is not there:
// a source outside the folder, or a missing one, is refused here, so that no page counts as checked that was not read.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { type DockerContext, DockerUsageError } from '../docker/context.js';
import { checkDaemon } from '../docker/engine.js';
import { PROJECT_FILE } from '../project-folder.js';
import { devImage, engineContainer, hostUser, mountPoint, refuseUnmountable } from './container.js';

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

/** The sites of the project file; none when it cannot be read: the engine then says what is wrong with it. */
async function localSites(cwd: string): Promise<LocalSite[]> {
  try {
    const { sites } = JSON.parse(await readFile(path.join(cwd, PROJECT_FILE), 'utf8')) as { sites?: LocalSite[] };
    return Array.isArray(sites) ? sites.filter((site) => site !== null && typeof site === 'object') : [];
  } catch {
    return [];
  }
}

interface LocalFolder {
  name: string;
  root: string;
}

function foldersOf(site: LocalSite): LocalFolder[] {
  const sources = Array.isArray(site.sources) ? site.sources : [];
  const local = sources.filter((source) => source?.plugin === 'local-markdown' && source.enabled !== false);
  const folders = local.map((source) => ({ name: `source ${String(source.id)}`, root: source.settings?.root }));
  const all = [{ name: 'code', root: site.code?.root }, ...folders];
  return all.filter((folder): folder is LocalFolder => typeof folder.root === 'string');
}

function folderProblem(cwd: string, { name, root }: LocalFolder): string | null {
  const absolute = path.resolve(cwd, root);
  const relative = path.relative(cwd, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    return `${name} reads ${root}, outside this folder`;
  return existsSync(absolute) ? null : `${name} reads ${root}, which does not exist`;
}

async function refuseUnseenFolders(cwd: string, site: string | undefined): Promise<void> {
  const sites = (await localSites(cwd)).filter((each) => site === undefined || each.id === site);
  const problems = sites.flatMap(foldersOf).flatMap((folder) => folderProblem(cwd, folder) ?? []);
  if (problems.length === 0) return;
  const lines = problems.map((problem) => `  ${problem}`);
  const why = 'The engine checks this folder in Docker and sees nothing outside it, so these pages would not be read:';
  const fix = `Correct ${PROJECT_FILE}, or move the folder into the project.`;
  throw new DockerUsageError([why, ...lines, fix].join('\n'));
}

/** Checks the project in `cwd`; `args`: the command's own flags as given. The exit code of the engine's check. */
export async function checkProjectInDocker(
  ctx: DockerContext,
  { args, site }: { args: readonly string[]; site: string | undefined },
  cwd: string = process.cwd(),
): Promise<number> {
  refuseUnmountable(cwd, 'page check');
  await refuseUnseenFolders(cwd, site);
  await checkDaemon(ctx);
  const { image, from } = await devImage(ctx, undefined, cwd);
  ctx.err(`Checking this project (${PROJECT_FILE}) with the Foliwake engine in Docker: ${image} (${from}).`);
  const container = engineContainer({ cwd, mount: mountPoint(cwd), user: hostUser() });
  return ctx.docker.attached(['run', '--rm', '--network', 'none', ...container, image, 'page', 'check', ...args]);
}

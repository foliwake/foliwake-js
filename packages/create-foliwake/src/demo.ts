// create-foliwake: a demo of the showroom as the files of a new project. Nothing of the download is run. What a reader
// does not get is data in the demo's own folder:
//
//   demos/<name>/template.json   { "leaveOut": ["content/audio"], "note": "One short line." }
//
// Both keys are optional, the file is not: it says that the demo may be taken, so a demo whose recordings must stay
// behind cannot be copied with them by forgetting the file. An unknown key or a path that names nothing is refused
// for the same reason.
import { withAgentSkill } from './agent-files.js';
import { demoConfigProblem, withoutIgnoreRules } from './demo-config.js';
import {
  type JsonObject,
  TEMPLATE_FILE,
  broken,
  demoFiles,
  demoNames,
  isObject,
  isSafePath,
  jsonOf,
} from './demo-files.js';
import { CONFIG_FILE_NAME, type ProjectFile } from './files.js';
import { CreateUsageError, TEMPLATES, localSiteId, packageName } from './options.js';
import { withoutLinksTo } from './page-links.js';
import { archiveAddress, fetchShowroom } from './showroom.js';
import type { TarArchive } from './tar.js';

const LOCKFILE = 'package-lock.json';
const TEMPLATE_KEYS = ['leaveOut', 'note'];
const MAX_NOTE = 300;

interface TemplateData {
  leaveOut: string[];
  note: string | null;
}

/** What the report says about a demo. */
export interface DemoSource {
  name: string;
  /** The showroom's commit, when the archive names it */
  commit: string | null;
  leftOut: string[];
  note: string | null;
}

export interface DemoProject {
  files: ProjectFile[];
  source: DemoSource;
}

export interface DemoInput {
  name: string;
  /** Absolute target folder (its base name names the package and the site) */
  target: string;
  siteId: string | null;
}

const isPathList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && isSafePath(item));

const isNote = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_NOTE && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);

function templateDataOf(name: string, files: readonly ProjectFile[]): TemplateData {
  const data = jsonOf(name, files, TEMPLATE_FILE);
  const unknown = Object.keys(data).find((key) => !TEMPLATE_KEYS.includes(key));
  if (unknown !== undefined) throw broken(name, `its ${TEMPLATE_FILE} has the unknown key ${JSON.stringify(unknown)}`);
  const { leaveOut = [], note = '' } = data;
  if (!isPathList(leaveOut)) throw broken(name, `"leaveOut" in its ${TEMPLATE_FILE} is no list of paths`);
  if (!isNote(note)) throw broken(name, `"note" in its ${TEMPLATE_FILE} is no line of at most ${MAX_NOTE} characters`);
  return { leaveOut, note: note || null };
}

const isWithin = (file: string, place: string): boolean => file === place || file.startsWith(`${place}/`);

/** The paths of the files that a copy does not get. */
function leftOutPaths(files: readonly ProjectFile[], leaveOut: readonly string[]): string[] {
  const isLeftOut = (file: string): boolean => leaveOut.some((place) => isWithin(file, place));
  return files.map((file) => file.path).filter(isLeftOut);
}

/** The demo without the paths it leaves out, without the lines that offer them, and without template.json itself. */
function withoutLeftOut(name: string, files: readonly ProjectFile[], leaveOut: readonly string[]): ProjectFile[] {
  const missing = leaveOut.find((place) => !files.some((file) => isWithin(file.path, place)));
  if (missing !== undefined) throw broken(name, `it wants to leave out ${missing}, which it does not have`);
  const leftOut = new Set(leftOutPaths(files, leaveOut));
  const kept = files.filter((file) => file.path !== TEMPLATE_FILE && !leftOut.has(file.path));
  if (leaveOut.length === 0) return kept; // no link can lead to a left-out file: no text is read
  return kept.map((file) => {
    const { bytes, problem } = withoutLinksTo(file, leftOut);
    if (problem) throw broken(name, `${file.path} ${problem}`);
    return { ...file, bytes };
  });
}

const jsonFile = (file: string, value: unknown): ProjectFile => ({
  path: file,
  bytes: Buffer.from(`${JSON.stringify(value, null, 2)}\n`),
});

/** package-lock.json has the name twice: its own, and that of the package in this folder. */
function renamedLockfile(lockfile: JsonObject, name: string): JsonObject {
  const { packages } = lockfile;
  if (!isObject(packages) || !isObject(packages[''])) return { ...lockfile, name };
  return { ...lockfile, name, packages: { ...packages, '': { ...packages[''], name } } };
}

/** The files that name the project, named after the new folder. Its configuration names no left-out file. */
function namedFiles(files: readonly ProjectFile[], leftOut: readonly string[], input: DemoInput): ProjectFile[] {
  const { name, target, siteId } = input;
  const paths = files.map((file) => file.path);
  const config = jsonOf(name, files, CONFIG_FILE_NAME);
  const problem = demoConfigProblem(config, paths, leftOut);
  if (problem) throw broken(name, `its ${CONFIG_FILE_NAME} cannot show it: ${problem}`);
  const site = withoutIgnoreRules((config.sites as [JsonObject])[0]);
  const project = packageName(target);
  const named = [
    jsonFile('package.json', { ...jsonOf(name, files, 'package.json'), name: project }),
    jsonFile(CONFIG_FILE_NAME, { ...config, sites: [{ ...site, id: localSiteId(siteId, target) }] }),
  ];
  if (!paths.includes(LOCKFILE)) return named;
  return [...named, jsonFile(LOCKFILE, renamedLockfile(jsonOf(name, files, LOCKFILE), project))];
}

function unknownTemplate(name: string, demos: readonly string[]): CreateUsageError {
  const known = demos.length > 0 ? `a demo (${demos.join(', ')})` : 'a demo (there is none now)';
  return new CreateUsageError(
    `Unknown template "${name}": use ${TEMPLATES.join(', ')}, or ${known}. Nothing was written.`,
  );
}

/** The files of a new project made from a demo in the showroom's archive. Throws CreateUsageError. */
export function demoProject(archive: TarArchive, input: DemoInput): DemoProject {
  const { name } = input;
  const demos = demoNames(archive);
  if (!demos.includes(name)) throw unknownTemplate(name, demos);
  const all = demoFiles(archive, name);
  const { leaveOut, note } = templateDataOf(name, all);
  const kept = withoutLeftOut(name, all, leaveOut);
  const named = namedFiles(kept, leftOutPaths(all, leaveOut), input);
  const files = kept.map((file) => named.find((each) => each.path === file.path) ?? file);
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, source: { name, commit: archive.commit, leftOut: leaveOut, note } };
}

/**
 * Downloads the showroom and takes one demo out of it, with this package's agent skill (agent-files.ts). Throws
 * CreateUsageError; nothing is written.
 */
export async function downloadDemo(input: DemoInput, env: NodeJS.ProcessEnv): Promise<DemoProject> {
  const { files, source } = demoProject(await fetchShowroom(input.name, archiveAddress(env)), input);
  return { files: await withAgentSkill(files), source };
}

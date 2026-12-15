// create-foliwake: a demo of the showroom as the files of a new project. The archive is foreign input: only plain
// files with plain names inside `demos/<name>/` are taken, within limits, and nothing of it is run. What a reader does
// not get is data in the demo's own folder:
//
//   demos/<name>/template.json   { "leaveOut": ["content/audio"], "note": "One short line." }
//
// Both keys are optional, the file is not: it says that the demo may be taken, so a demo whose recordings must stay
// behind cannot be copied with them by forgetting the file. An unknown key or a path that names nothing is refused
// for the same reason.
import { CONFIG_FILE_NAME, type ProjectFile } from './files.js';
import { CreateUsageError, TEMPLATES, localSiteId, packageName } from './options.js';
import { withoutLinksTo } from './page-links.js';
import { archiveAddress, fetchShowroom } from './showroom.js';
import type { TarArchive, TarEntry } from './tar.js';

const TEMPLATE_FILE = 'template.json';
const TEMPLATE_KEYS = ['leaveOut', 'note'];
const TAKEABLE = /^[^/]+\/demos\/([a-z0-9][a-z0-9-]*)\/template\.json$/;
const MAX_FILES = 1000;
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_NOTE = 300;

/** One part of a path: letters, digits and `_ . @ + -`, not `.` or `..`, no dot at the end, and no Git metadata. */
const SAFE_PART = /^(?!\.git$)[\w.@+-]*[\w@+-]$/i;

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

function broken(name: string, problem: string): CreateUsageError {
  return new CreateUsageError(
    `The demo "${name}" cannot be used: ${problem}. Nothing was written. A newer create-foliwake may know it ` +
      '(`npm create foliwake@latest`); otherwise please report this.',
  );
}

const isSafePath = (file: string): boolean => file.split('/').every((part) => SAFE_PART.test(part));

function namesIn(archive: TarArchive): string[] {
  const names = archive.entries.map((entry) => TAKEABLE.exec(entry.path)?.[1]);
  return names.filter((name) => name !== undefined).sort();
}

/** The entries below `demos/<name>/`, with paths relative to it. The archive has one folder around everything. */
function entriesOf(archive: TarArchive, name: string): TarEntry[] {
  const inDemo = new RegExp(`^[^/]+/demos/${name}/`);
  const entries = archive.entries.filter((entry) => inDemo.test(entry.path) && entry.kind !== 'folder');
  return entries.map((entry) => ({ ...entry, path: entry.path.replace(inDemo, '') }));
}

function checkEntries(name: string, entries: readonly TarEntry[]): void {
  const unsafe = entries.find((entry) => !isSafePath(entry.path));
  if (unsafe) throw broken(name, `it has a file with an unsafe name, ${JSON.stringify(unsafe.path)}`);
  const link = entries.find((entry) => entry.kind === 'link');
  if (link) throw broken(name, `${link.path} is a link, and only plain files are taken`);
  if (entries.length > MAX_FILES) throw broken(name, `it has more than ${MAX_FILES} files`);
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes.length, 0);
  if (bytes > MAX_BYTES) throw broken(name, `its files are larger than ${MAX_BYTES / 1024 / 1024} MiB`);
}

function jsonOf(name: string, files: readonly ProjectFile[], file: string): Record<string, unknown> {
  const bytes = files.find((each) => each.path === file)?.bytes;
  if (!bytes) throw broken(name, `it has no ${file}`);
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // The same answer as for a value that is no object.
  }
  throw broken(name, `its ${file} is no JSON object`);
}

const isPathList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && isSafePath(item));

const isNote = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_NOTE && !/\p{Cc}/u.test(value);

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

/** The demo without the paths it leaves out, without the lines that offer them, and without template.json itself. */
function withoutLeftOut(name: string, files: readonly ProjectFile[], leaveOut: readonly string[]): ProjectFile[] {
  const missing = leaveOut.find((place) => !files.some((file) => isWithin(file.path, place)));
  if (missing !== undefined) throw broken(name, `it wants to leave out ${missing}, which it does not have`);
  const isLeftOut = (file: string): boolean => leaveOut.some((place) => isWithin(file, place));
  const kept = files.filter((file) => file.path !== TEMPLATE_FILE && !isLeftOut(file.path));
  return kept.map((file) => {
    const { bytes, stillLinked } = withoutLinksTo(file, isLeftOut);
    if (stillLinked) throw broken(name, `${file.path} links ${stillLinked}, which is left out`);
    return { ...file, bytes };
  });
}

const jsonFile = (file: string, value: unknown): ProjectFile => ({
  path: file,
  bytes: Buffer.from(`${JSON.stringify(value, null, 2)}\n`),
});

/** package.json and the local configuration, named after the new folder. */
function namedFiles(files: readonly ProjectFile[], { name, target, siteId }: DemoInput): ProjectFile[] {
  const manifest = jsonOf(name, files, 'package.json');
  const config = jsonOf(name, files, CONFIG_FILE_NAME);
  const [site, ...others] = Array.isArray(config.sites) ? config.sites : [];
  if (!site || others.length > 0) throw broken(name, `its ${CONFIG_FILE_NAME} does not list exactly one site`);
  const id = localSiteId(siteId, target);
  return [
    jsonFile('package.json', { ...manifest, name: packageName(target) }),
    jsonFile(CONFIG_FILE_NAME, { ...config, sites: [{ ...site, id }] }),
  ];
}

function unknownTemplate(name: string, archive: TarArchive): CreateUsageError {
  const demos = namesIn(archive);
  const known = demos.length > 0 ? `a demo (${demos.join(', ')})` : 'a demo (there is none now)';
  return new CreateUsageError(
    `Unknown template "${name}": use ${TEMPLATES.join(', ')}, or ${known}. Nothing was written.`,
  );
}

/** The files of a new project made from a demo in the showroom's archive. Throws CreateUsageError. */
export function demoProject(archive: TarArchive, input: DemoInput): DemoProject {
  const { name } = input;
  if (!namesIn(archive).includes(name)) throw unknownTemplate(name, archive);
  const entries = entriesOf(archive, name);
  checkEntries(name, entries);
  const { leaveOut, note } = templateDataOf(name, entries);
  const kept = withoutLeftOut(name, entries, leaveOut);
  const named = namedFiles(kept, input);
  const files = kept.map(({ path: file, bytes }) => named.find((each) => each.path === file) ?? { path: file, bytes });
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files, source: { name, commit: archive.commit, leftOut: leaveOut, note } };
}

/** Downloads the showroom and takes one demo out of it. Throws CreateUsageError; nothing is written. */
export async function downloadDemo(input: DemoInput, env: NodeJS.ProcessEnv): Promise<DemoProject> {
  return demoProject(await fetchShowroom(input.name, archiveAddress(env)), input);
}

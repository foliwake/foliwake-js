// `foliwake asset export`: the originals of the media catalog as files, and the list of what they are. All that can
// stop it is looked for before the first file is written; then a picture is fetched unless it is there already, and
// the list comes last, so a folder with a list is a finished export.
import { Transform, type Readable, pipeline } from 'node:stream';

import type { FilesClient } from '../files/files-http.js';
import type { Catalog, MediaItem } from './add-picture.js';
import { type Moment, catalogMoment, changedSince } from './catalog-moment.js';
import {
  DamagedPicture,
  type ExportFolder,
  digestIn,
  finishFolder,
  isOwn,
  openLog,
  putPicture,
  readFolder,
} from './export-folder.js';
import {
  ExportError,
  type ExportScope,
  LIST_SCHEMA,
  type ListedItem,
  type ListedVersion,
  fileFor,
  refuseUnfitNames,
} from './export-list.js';
import { isAboutOriginal, isUnread, readOriginal } from './original.js';
import { codeOf } from './requests.js';
import { eachOf } from './several.js';
import { transferSum } from './transfer-sum.js';

/** The server keeps at most four originals in memory at once, for everybody. */
const FETCHES_AT_ONCE = 3;
const FILES_READ_AT_ONCE = 4;
const TRIES = 3;
const PAUSE_MS = 500;
/** So many files are named in one refusal. */
const NAMED = 10;

/** A picture the server could not give. */
export interface MissingPicture {
  name: string;
  version: number;
  file: string;
  problem: string;
  code?: string;
}

/** What an export did, filled as it goes. */
export interface ExportReport {
  server: string;
  site: string;
  folder: string;
  takenAt?: string;
  items: number;
  /** Pictures of the export, and what became of them; `bytes` is what was fetched. */
  files: number;
  here: number;
  fetched: number;
  bytes: number;
  missing: MissingPicture[];
  /** Earlier versions that were not asked for. */
  earlierVersions: number;
  /** Items that changed while the pictures were fetched. */
  changedSince?: number;
  /** Files of an earlier export that the list does not name any more; they are left. */
  leftOver: string[];
}

export const emptyExport = ({ server, site }: ExportScope, folder: string): ExportReport => ({
  server,
  site,
  folder,
  items: 0,
  files: 0,
  here: 0,
  fetched: 0,
  bytes: 0,
  missing: [],
  earlierVersions: 0,
  leftOver: [],
});

/** One picture of the export. */
interface Wanted {
  id: string;
  name: string;
  file: string;
  version: MediaItem['versions'][number];
}

/** A picture that is to be fetched; `isNew`: no file has its name. */
interface Fetch extends Wanted {
  isNew: boolean;
}

function wantedOf({ id, path: name, current, versions }: MediaItem, allVersions: boolean): Wanted[] {
  const taken = versions.filter(({ n }) => allVersions || n === current);
  return taken.map((version) => ({ id, name, version, file: fileFor(name, version, version.n === current) }));
}

/** What the folder has of a picture: a file that is not of an export and differs is in the way. */
async function judged(folder: ExportFolder, wanted: Wanted): Promise<'here' | 'in the way' | Fetch> {
  const { file, version } = wanted;
  const sha256 = await digestIn(folder.root, file);
  if (sha256 === version.sha256) return 'here';
  if (sha256 !== null && !isOwn(folder, file, sha256)) return 'in the way';
  return { ...wanted, isNew: sha256 === null };
}

function refuseInTheWay(files: readonly string[]): void {
  if (files.length === 0) return;
  const more = files.length > NAMED ? `, and ${files.length - NAMED} more` : '';
  const named = `${[...files].sort().slice(0, NAMED).join(', ')}${more}`;
  throw new ExportError(
    `Other files are in the way: ${named}. The export wrote none of them as they are now, so it replaces none. ` +
      'Move them away, or name another folder. Nothing was written.',
  );
}

async function toFetch(folder: ExportFolder, all: readonly Wanted[], report: ExportReport): Promise<Fetch[]> {
  const fetches: Fetch[] = [];
  const inTheWay: string[] = [];
  await eachOf(all, FILES_READ_AT_ONCE, async (wanted) => {
    const what = await judged(folder, wanted);
    if (what === 'here') report.here += 1;
    else if (what === 'in the way') inTheWay.push(wanted.file);
    else fetches.push(what);
  });
  refuseInTheWay(inTheWay);
  return fetches;
}

/** The stream as it is; `onBytes` hears how much has passed. */
function counted(body: Readable, onBytes: (done: number) => void): Readable {
  let done = 0;
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, next) {
      done += chunk.byteLength;
      onBytes(done);
      next(null, chunk);
    },
  });
  return pipeline(body, tap, () => undefined); // a failure of either side ends the other, and its reader hears of it
}

/** Whether another try may bring the picture: bytes that broke off, came damaged, or were not read in time. */
const mayComeAgain = (error: unknown): boolean =>
  error instanceof DamagedPicture || error instanceof TypeError || isUnread(error);

async function fetched(client: FilesClient, folder: ExportFolder, one: Fetch, onBytes: (done: number) => void) {
  const { file, id, version, isNew } = one;
  const { n, sha256, bytes } = version;
  const body = async () => counted(await readOriginal(client, id, n), onBytes);
  for (let tried = 1; ; tried += 1) {
    try {
      return await putPicture(folder, { file, sha256, bytes }, isNew, body);
    } catch (error) {
      if (tried >= TRIES || !mayComeAgain(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS * tried));
    }
  }
}

/** The failure of one picture for the report; any other failure ends the export. */
function missingOf({ name, file, version }: Fetch, error: unknown): MissingPicture {
  if (!(error instanceof DamagedPicture) && !isAboutOriginal(error)) throw error;
  const code = codeOf(error);
  const problem = (error as Error).message;
  return { name, version: version.n, file, problem, ...(code === null ? {} : { code }) };
}

async function fetchAll(client: FilesClient, folder: ExportFolder, fetches: readonly Fetch[], report: ExportReport) {
  const total = fetches.reduce((sum, { version }) => sum + version.bytes, 0);
  const progress = transferSum(client, 'receiving', total);
  await eachOf(fetches, FETCHES_AT_ONCE, async (one) => {
    const { file, version } = one;
    try {
      await fetched(client, folder, one, (done) => progress.show(file, done));
      report.fetched += 1;
      report.bytes += version.bytes;
    } catch (error) {
      report.missing.push(missingOf(one, error));
    }
    progress.settle(file, version.bytes);
  });
}

function listedVersion({ file, version }: Wanted, missing: ReadonlyMap<string, string>): ListedVersion {
  const { n, sha256, bytes, ext, at } = version;
  const problem = missing.get(file);
  const facts = { n, sha256, bytes, ext, at };
  return problem === undefined ? { ...facts, file } : { ...facts, file: null, problem };
}

function listedItem(item: MediaItem, allVersions: boolean, missing: ReadonlyMap<string, string>): ListedItem {
  const { id, path: name, title, alt, tags, aliases, current } = item;
  const versions = wantedOf(item, allVersions).map((wanted) => listedVersion(wanted, missing));
  return { name, id, title, alt, tags, formerNames: aliases, current, versions };
}

const sortedNumbers = (items: readonly MediaItem[]): MediaItem[] =>
  items.map((item) => ({ ...item, versions: [...item.versions].sort((a, b) => a.n - b.n) }));

async function read(catalog: Catalog, { site, under }: ExportScope): Promise<Moment> {
  const moment = await catalogMoment(catalog, under);
  if (under !== null && moment.items.length === 0) throw new ExportError(`Site ${site} has no items below ${under}.`);
  return { ...moment, items: sortedNumbers(moment.items) };
}

/** Exports into the folder `root`; `onPlan` hears how much there is to fetch before that begins. */
export async function exportPictures(
  catalog: Catalog,
  root: string,
  scope: ExportScope,
  report: ExportReport,
  onPlan: (toFetch: number, bytes: number) => void,
): Promise<void> {
  const { under, allVersions } = scope;
  const folder = await readFolder(root, scope);
  const moment = await read(catalog, scope);
  const { items, takenAt } = moment;
  const all = items.flatMap((item) => wantedOf(item, allVersions));
  refuseUnfitNames(all.map(({ name, file, version }) => ({ name, file, ext: version.ext })));
  Object.assign(report, { takenAt, items: items.length, files: all.length });
  report.earlierVersions = items.reduce((sum, { versions }) => sum + versions.length, 0) - all.length;
  const fetches = await toFetch(folder, all, report);
  onPlan(
    fetches.length,
    fetches.reduce((sum, { version }) => sum + version.bytes, 0),
  );
  await openLog(folder);
  await fetchAll(catalog.files, folder, fetches, report);
  const missing = new Map(report.missing.map(({ file, code, problem }) => [file, code ?? problem]));
  const listed = items.map((item) => listedItem(item, allVersions, missing));
  await finishFolder(folder, { schema: LIST_SCHEMA, ...scope, takenAt, items: listed }, missing.size === 0);
  const named = new Set(all.map(({ file }) => file));
  report.leftOver = folder.listed.filter((file) => !named.has(file));
  report.changedSince = await changedSince(catalog, under, moment);
}

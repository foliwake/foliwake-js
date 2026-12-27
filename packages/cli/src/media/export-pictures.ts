// `foliwake asset export`: every picture of the media catalog as a file, and the list of what they are, as one whole
// copy or none.
//
// No answer of the server names the state of the catalog it was made from, so one state is proved: every change of an
// item gives it another revision, and an item leaves the list only for the trash. When a list asked for after all items
// were read has as many items as it counts itself, and each at the revision and the name that were read, then the
// catalog was so at the moment that list was begun. Otherwise what changed is read again.
import path from 'node:path';
import { Readable } from 'node:stream';

import { type FilesClient, FilesApiError, request, unexpectedAnswer } from '../files/files-http.js';
import type { Catalog, MediaItem } from './add-picture.js';
import { type ItemRows, allItems } from './all-items.js';
import {
  DamagedPicture,
  type OnBytes,
  type PictureFile,
  StalledDownload,
  UnfinishedExport,
  refuseExisting,
} from './export-folder.js';
import { ExportError, LIST_SCHEMA, type ListedItem, fileFor, requireItems } from './export-list.js';
import { readPatiently } from './requests.js';
import { eachOf } from './several.js';
import { toldAsOne } from './transfer-sum.js';

const READS_AT_ONCE = 4;
/** The server keeps at most four originals in memory at once, for everybody. */
const FETCHES_AT_ONCE = 3;
const TRIES = 3;
const PAUSE_MS = 500;
/** How often the catalog is read again because it changed meanwhile. */
const ROUNDS = 5;
/** So long a download may bring nothing. */
export const STALL_MS = 60_000;

/** What an export did, filled as it goes. */
export interface ExportReport {
  server: string;
  site: string;
  folder: string;
  /** Whether `folder` is there now: an export that is not finished is in `<folder>.unfinished`. */
  finished: boolean;
  takenAt?: string;
  pictures: number;
  fetched: number;
  /** What was fetched. */
  bytes: number;
  /** The names of the pictures that the server does not have any more. */
  missing: string[];
}

export interface ExportOptions {
  acceptMissing: boolean;
  /** Hears how many pictures are to be fetched, and their bytes. */
  onFetch(pictures: number, bytes: number): void;
  stallMs?: number;
}

type Known = Map<string, MediaItem>;

function listed(item: MediaItem): ListedItem & { file: string } {
  const { id, path: name, title, alt, tags, aliases: formerNames, current } = item;
  const { sha256, bytes, ext } = item.versions.find(({ n }) => n === current)!;
  const file = fileFor(name, ext);
  return { name, id, title, alt, tags, formerNames, version: current, sha256, bytes, ext, file };
}

const changedRows = ({ items }: ItemRows, known: Known) =>
  items.filter(({ id, rev, path: name }) => known.get(id)?.rev !== rev || known.get(id)?.path !== name);

const isSameState = (rows: ItemRows, known: Known): boolean =>
  rows.isWhole && rows.items.length === known.size && changedRows(rows, known).length === 0;

/** Forgets what a whole list does not have any more: it is in the trash. A list with a gap says nothing of the rest. */
function forgetGone({ isWhole, items }: ItemRows, known: Known): void {
  if (!isWhole) return;
  const there = new Set(items.map(({ id }) => id));
  for (const id of known.keys()) if (!there.has(id)) known.delete(id);
}

async function readChanged({ core, site }: Catalog, rows: ItemRows, known: Known): Promise<void> {
  forgetGone(rows, known);
  await eachOf(changedRows(rows, known), READS_AT_ONCE, async ({ id }) => {
    const item = await readPatiently(() => core.media.get({ site, item: `~${id}` }));
    // Put in the trash since the list: it is not exported, and the next list does not have it.
    if (item.state === 'trashed') known.delete(id);
    else known.set(id, item);
  });
}

async function originalOf(client: FilesClient, { id, version }: ListedItem): Promise<Readable> {
  const { origin, site } = client;
  const items = `${origin}/api/sites/${encodeURIComponent(site)}/media/items`;
  const url = `${items}/${encodeURIComponent(id)}/versions/${version}`;
  return request(client, url, {}, async (response) => {
    if (response.body === null) throw unexpectedAnswer(response.status, 'without the bytes of the picture');
    return Readable.fromWeb(response.body as never);
  });
}

/** Whether another try may bring the picture: bytes that broke off, came damaged, or were not read in time. */
const mayComeAgain = (error: unknown): boolean =>
  error instanceof DamagedPicture ||
  error instanceof StalledDownload ||
  error instanceof TypeError ||
  (error instanceof FilesApiError && error.code === 'MEDIA_ORIGINAL_UNREAD');

async function fetchPicture(
  client: FilesClient,
  copy: UnfinishedExport,
  item: ListedItem & PictureFile,
  { stallMs = STALL_MS }: ExportOptions,
  onBytes: OnBytes,
): Promise<void> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await copy.put(item, await originalOf(client, item), stallMs, onBytes);
    } catch (error) {
      if (tried >= TRIES || !mayComeAgain(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS * tried));
    }
  }
}

/** Whether the server does not have the picture any more, or has other bytes in its place. */
const isLost = (error: unknown): boolean =>
  error instanceof DamagedPicture || (error instanceof FilesApiError && error.code === 'MEDIA_ORIGINAL_MISSING');

/** One export under way. */
class Export {
  private readonly known: Known = new Map();
  /** The SHA-256 of each file as this run read or wrote it last. */
  private readonly held = new Map<string, string>();
  private readonly lost = new Set<string>();

  constructor(
    private readonly catalog: Catalog,
    private readonly copy: UnfinishedExport,
    private readonly options: ExportOptions,
    private readonly report: ExportReport,
  ) {}

  private pictures() {
    return [...this.known.values()].map(listed).sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  private async toFetch() {
    const open = this.pictures().filter(
      (item) => this.held.get(item.file) !== item.sha256 && !this.lost.has(keyOf(item)),
    );
    const absent: typeof open = [];
    await eachOf(open, READS_AT_ONCE, async (item) => {
      if (await this.copy.has(item)) this.held.set(item.file, item.sha256);
      else absent.push(item);
    });
    return absent;
  }

  private async fetchAbsent(): Promise<void> {
    const { files } = this.catalog;
    const absent = await this.toFetch();
    const total = absent.reduce((sum, { bytes }) => sum + bytes, 0);
    if (absent.length > 0) this.options.onFetch(absent.length, total);
    const progressOf = toldAsOne(files, 'receiving', total);
    await eachOf(absent, FETCHES_AT_ONCE, async (item) => {
      try {
        await fetchPicture(files, this.copy, item, this.options, progressOf(item.file));
        this.held.set(item.file, item.sha256);
        this.report.fetched += 1;
        this.report.bytes += item.bytes;
      } catch (error) {
        if (!isLost(error)) throw error;
        this.lost.add(keyOf(item));
      }
    });
  }

  /** Reads and fetches until the catalog is as it was read; answers the moment at which it was so. */
  private async settle(): Promise<string> {
    let rows = await allItems(this.catalog, {}, readPatiently);
    for (let round = 1; round <= ROUNDS; round += 1) {
      await readChanged(this.catalog, rows, this.known);
      requireItems(this.pictures(), 'The answer of the server');
      await this.fetchAbsent();
      const now = new Date().toISOString();
      rows = await allItems(this.catalog, {}, readPatiently);
      if (isSameState(rows, this.known)) return now;
    }
    throw new ExportError(
      'The catalog keeps changing, so the export is not finished. Run the command again when nobody works on it.',
    );
  }

  async run(): Promise<void> {
    const { report, catalog, options } = this;
    const takenAt = await this.settle();
    const items = this.pictures();
    report.pictures = items.length;
    report.missing = items.filter((item) => this.lost.has(keyOf(item))).map(({ name }) => name);
    if (report.missing.length > 0 && !options.acceptMissing) return;
    const written = items.map((item) => (this.lost.has(keyOf(item)) ? { ...item, file: null } : item));
    const { origin: server, site } = catalog.files;
    await this.copy.finish({ schema: LIST_SCHEMA, server, site, takenAt, items: written });
    Object.assign(report, { takenAt, finished: true });
  }
}

const keyOf = ({ file, sha256 }: { file: string; sha256: string }): string => `${sha256} ${file}`;

export const emptyExport = ({ origin: server, site }: FilesClient, folder: string): ExportReport => ({
  server,
  site,
  folder: path.resolve(folder),
  finished: false,
  pictures: 0,
  fetched: 0,
  bytes: 0,
  missing: [],
});

/** Exports into `report.folder`, which must not be there yet. */
export async function exportPictures(catalog: Catalog, report: ExportReport, options: ExportOptions): Promise<void> {
  await refuseExisting(report.folder);
  const copy = await UnfinishedExport.open(report.folder, report);
  try {
    await new Export(catalog, copy, options, report).run();
  } finally {
    copy.close();
  }
}

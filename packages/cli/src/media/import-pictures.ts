// `foliwake asset import`: the pictures of an export become items of a site's media catalog. First everything is looked
// at (the files, the site, the server's own rules) and told as a plan; then each item is worked on for itself, and what
// one of them meets does not stop the others. A second run looks again and does what is left.
import { endsCommand } from '../files/file-end.js';
import type { Tally } from '../files/upload.js';
import { type Catalog, type MediaItem, PictureError, applied, bytesOf } from './add-picture.js';
import { digestIn, placeOf } from './export-folder.js';
import type { ExportList, ListedItem } from './export-list.js';
import { type Decision, type HeldVersion, type ImportOptions, type Word, decide } from './import-plan.js';
import { askPlan, askSite } from './import-site.js';
import { Unanswered, changeOnce, codeOf, readPatiently } from './requests.js';
import { eachOf } from './several.js';
import { type TransferSum, transferSum } from './transfer-sum.js';

const FILES_READ_AT_ONCE = 4;
const ITEMS_AT_ONCE = 3;

/** Why the files of an item cannot be used; undefined: they can. */
async function damageOf(root: string, { versions, current }: ListedItem): Promise<string | undefined> {
  for (const { n, file, sha256, problem } of versions) {
    if (file === null) {
      if (n !== current) continue; // left out, and said so
      return `the export could not get its picture${problem === undefined ? '' : ` (${problem})`}`;
    }
    const found = await digestIn(root, file).catch((error: unknown) => error as Error);
    if (found instanceof Error) return found.message;
    if (found === null) return `${file} is not in the folder`;
    if (found !== sha256) return `${file} is not the picture of the list (another SHA-256)`;
  }
  return undefined;
}

/** What the import would do with each item of the list, in its order. */
export async function planImport(
  catalog: Catalog,
  root: string,
  list: ExportList,
  options: ImportOptions,
): Promise<Decision[]> {
  const damaged = new Map<ListedItem, string | undefined>();
  await eachOf(list.items, FILES_READ_AT_ONCE, async (item) => {
    damaged.set(item, await damageOf(root, item));
  });
  const names = await askSite(catalog, list.items);
  const decisions = list.items.map((item) => decide(item, names, list, options, damaged.get(item)));
  await askPlan(catalog, decisions);
  return decisions;
}

/** What became of an item with work. */
export interface ImportedItem {
  name: string;
  outcome: 'done' | 'failed' | 'not-tried';
  /** Its id in this site, once it has one. */
  id?: string;
  /** Changes of the catalog that were saved. */
  changes: number;
  /** Bytes sent, also of a picture that was not taken in the end. */
  sent: number;
}

/** An item under work: how it is in the site now. */
interface Current {
  item: Pick<MediaItem, 'id' | 'rev'> | null;
  changes: number;
  sent: Tally;
}

/** What the work on an item is done with. */
interface Tools {
  catalog: Catalog;
  root: string;
  progress: TransferSum;
}

type Answer = Promise<{ item: MediaItem }>;

/** Makes one change. When it is saved and only its answer is lost, the item is read again under `name`. */
async function change({ catalog }: Tools, now: Current, name: string, make: () => Answer): Promise<void> {
  const { core, site } = catalog;
  try {
    now.item = (await make()).item;
  } catch (error) {
    if (!(error instanceof Unanswered) || error.outcome !== 'saved') throw error;
    now.item = await readPatiently(() => core.media.get({ site, item: name }));
  }
  now.changes += 1;
}

async function sendVersion(tools: Tools, now: Current, decision: Decision, version: HeldVersion): Promise<void> {
  const { catalog, root, progress } = tools;
  const { core, site } = catalog;
  const { title, alt, tags } = decision.item;
  const { file, sha256, ext } = version;
  const bytes = await bytesOf({ file, source: await placeOf(root, file), format: ext });
  if (bytes.id.sha256 !== sha256) throw new PictureError(`${file} changed since it was checked.`);
  const files = { ...catalog.files, onTransfer: onlySent(file, progress) };
  const there = now.item;
  const path = decision.work!.names[0]!;
  const texts = { title, tags, ...(alt === null ? {} : { alt }) };
  const create = (request: string) =>
    core.media.create({ site, request, path, file: bytes.id, ...texts, allowDuplicate: true });
  const add = (request: string) =>
    core.media.addVersion({ site, request, item: `~${there!.id}`, rev: there!.rev, file: bytes.id });
  const send = () => applied({ ...catalog, files }, { file, format: ext }, bytes, there ? add : create, now.sent);
  await change(tools, now, there ? `~${there.id}` : path, send);
  progress.settle(file, version.bytes);
}

const onlySent =
  (file: string, progress: TransferSum): NonNullable<Catalog['files']['onTransfer']> =>
  (event) => {
    if (event.state === 'sending') progress.show(file, event.done);
  };

async function move(tools: Tools, now: Current, to: string): Promise<void> {
  const { core, site } = tools.catalog;
  const { id, rev } = now.item!;
  const make = () => changeOnce((request) => core.media.move({ site, request, item: `~${id}`, rev, to }));
  await change(tools, now, `~${id}`, make);
}

async function setWords(tools: Tools, now: Current, item: ListedItem, words: readonly Word[]): Promise<void> {
  const { core, site } = tools.catalog;
  const { id, rev } = now.item!;
  const all = { title: item.title, alt: item.alt ?? {}, tags: item.tags }; // no language: the text is taken away
  const texts = Object.fromEntries(words.map((word) => [word, all[word]]));
  const make = () => changeOnce((request) => core.media.edit({ site, request, item: `~${id}`, rev, ...texts }));
  await change(tools, now, `~${id}`, make);
}

/** Versions first, then the names: when an item is found under its own name, it is whole. */
async function workOn(tools: Tools, now: Current, decision: Decision): Promise<void> {
  const { from, versions, names, words } = decision.work!;
  now.item = from;
  for (const version of versions) await sendVersion(tools, now, decision, version);
  const isMade = from === null; // under the first name
  for (const name of isMade ? names.slice(1) : names) await move(tools, now, name);
  if (words.length > 0) await setWords(tools, now, decision.item, words);
}

/** Told of each item when its work is over; a failure is told with it. */
export type OnImported = (done: ImportedItem, decision: Decision, error?: unknown) => Promise<void> | void;

export const bytesToSend = (decisions: readonly Decision[]): number =>
  decisions.flatMap(({ work }) => work?.versions ?? []).reduce((sum, { bytes }) => sum + bytes, 0);

/** Does the work of the plan. A failure that is not about one item ends it, once the items under way are done. */
export async function importPictures(
  catalog: Catalog,
  root: string,
  decisions: readonly Decision[],
  onImported: OnImported,
): Promise<void> {
  const progress = transferSum(catalog.files, 'sending', bytesToSend(decisions));
  const tools = { catalog, root, progress };
  const withWork = decisions.filter(({ work }) => work !== null);
  await eachOf(withWork, ITEMS_AT_ONCE, async (decision) => {
    const now: Current = { item: null, changes: 0, sent: { sent: 0 } };
    const done = (outcome: ImportedItem['outcome']): ImportedItem => {
      const id = now.item === null ? {} : { id: now.item.id };
      return { name: decision.item.name, outcome, ...id, changes: now.changes, sent: now.sent.sent };
    };
    try {
      await workOn(tools, now, decision);
      await onImported(done('done'), decision);
    } catch (error) {
      await onImported(done('failed'), decision, error);
      if (endsCommand(error)) throw error;
    }
  });
}

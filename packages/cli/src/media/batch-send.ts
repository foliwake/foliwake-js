// `foliwake asset send`: the requests for a checked list, one for each picture. Each holds only while the catalog is as
// the list says: a new item needs a free name, a version the listed revision. So a second run, or an answer that is
// late, can neither undo what somebody else did nor add a version twice, and nothing of a run has to be remembered.
import { endsCommand } from '../files/file-end.js';
import type { Tally } from '../files/upload.js';
import type { DraftsFolder } from '../local-runtime.js';
import { type Catalog, ItemError, applied } from './add-item.js';
import { type CheckedEntry, isInPlace, isToBeSent, wordsNote } from './batch-check.js';
import type { BatchEntry } from './batch-list.js';
import { openDraft } from './draft-states.js';
import { Unanswered } from './requests.js';
import { eachOf } from './several.js';
import { askNames } from './site-names.js';
import { sendingAsOne } from './transfer-sum.js';

const AT_ONCE = 3;

/**
 * `there`: the catalog shows the picture, and not known to be by this run. `not-confirmed`: nobody said that the change
 * is saved, or the catalog does not show it now.
 */
export type Outcome = 'done' | 'there' | 'failed' | 'not-tried' | 'not-confirmed';

/** What became of one request. */
export interface SentEntry {
  outcome: 'done' | 'there' | 'failed' | 'not-confirmed';
  /** Bytes sent, also of a picture that was not taken in the end. */
  sent: number;
  /** What of the list the catalog has otherwise. */
  notes: string[];
  error?: unknown;
}

/** The one request for a picture. The words of a new item go with it; a version has none. */
function changeFor({ core, site }: Catalog, entry: BatchEntry) {
  const { name, sha256, bytes, ext } = entry;
  const file = { sha256, bytes, ext };
  if (entry.replaces !== null) {
    const { item, rev } = entry.replaces;
    return (request: string) => core.media.addVersion({ site, request, item: `~${item}`, rev, file });
  }
  const { title, alt, tags } = entry;
  const words = {
    ...(title === null ? {} : { title }),
    ...(alt === null ? {} : { alt }),
    ...(tags.length === 0 ? {} : { tags }),
  };
  return (request: string) => core.media.create({ site, request, path: name, file, ...words });
}

/** Reads the draft again, so that what is sent is what was approved, and sends it. */
async function sendOne(
  catalog: Catalog,
  folder: DraftsFolder,
  { entry, draft }: CheckedEntry,
  tally: Tally,
): Promise<Pick<SentEntry, 'outcome' | 'notes'>> {
  const { file } = draft!;
  const opened = await openDraft(folder, draft!);
  if (typeof opened === 'string') throw new ItemError(`${file}: ${opened}.`);
  const { picture, body } = opened;
  if (picture.sha256 !== entry.sha256) throw new ItemError(`${file} changed since it was checked.`);
  const { sha256, bytes, ext } = entry;
  const source = async (offset: number, length: number) => body.subarray(offset, offset + length);
  const change = changeFor(catalog, entry);
  const { outcome, item } = await applied(catalog, { path: file, source, sha256, bytes, ext }, change, tally);
  // Somebody else put the picture there since the check, with words of their own.
  if (outcome === 'unchanged') return { outcome: 'there', notes: wordsNote(entry, item) };
  return { outcome: 'done', notes: [] };
}

export const bytesToSend = (checked: readonly CheckedEntry[]): number =>
  checked.filter(isToBeSent).reduce((sum, { entry }) => sum + entry.bytes, 0);

/** Told of each picture when its request is over. */
export type OnSent = (checked: CheckedEntry, sent: SentEntry) => Promise<void>;

/** Sends the pictures. A failure that is not about one picture ends it, once those under way are done. */
export async function sendBatch(
  catalog: Catalog,
  folder: DraftsFolder,
  all: readonly CheckedEntry[],
  onSent: OnSent,
): Promise<void> {
  const told = { ...catalog, files: sendingAsOne(catalog.files, bytesToSend(all)) };
  await eachOf(all.filter(isToBeSent), AT_ONCE, async (checked) => {
    const tally: Tally = { sent: 0 };
    try {
      const done = await sendOne(told, folder, checked, tally);
      await onSent(checked, { ...done, sent: tally.sent });
    } catch (error) {
      const outcome = error instanceof Unanswered ? 'not-confirmed' : 'failed';
      await onSent(checked, { outcome, sent: tally.sent, notes: [], error });
      if (endsCommand(error)) throw error;
    }
  });
}

/** By name: the notes about its words. A name that does not show its picture is not there. */
export type InPlace = ReadonlyMap<string, readonly string[]>;

/** The names of the list that show its picture now, each with what the item has of the listed words otherwise. */
export async function lookInPlace(catalog: Catalog, entries: readonly BatchEntry[]): Promise<InPlace> {
  const { names } = await askNames(
    catalog,
    entries.map(({ name }) => name),
  );
  const inPlace = entries.filter((entry) => isInPlace(entry, names.get(entry.name)));
  return new Map(inPlace.map((entry) => [entry.name, wordsNote(entry, names.get(entry.name)!)]));
}

/** What is told of a picture in the end, when the catalog was asked whether it shows it. */
export function settled(outcome: Outcome, isShown: boolean): Outcome {
  if (isShown) return outcome === 'done' ? 'done' : 'there';
  return outcome === 'done' || outcome === 'there' ? 'not-confirmed' : outcome;
}

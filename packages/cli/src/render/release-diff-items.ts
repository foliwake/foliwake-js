// How one page differs, for `foliwake release diff`: its pictures and files by name and version, and the rest of what
// the server tells. What is not known is said as such, never left out as if there were nothing.
import { sizeText } from '../files/transfer-text.js';
import { nounOf } from '../media/item-kinds.js';
import type { ChangedPage, Detail } from '../release-diff/read-diff.js';

export type Difference = NonNullable<ChangedPage['difference']>;
export type ItemChange = Difference['items']['changes'][number];
type FileChange = Difference['files']['changes'][number];
type Versions = ItemChange['live'];

const NOT_NAMED = 'you may not read which';

export const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The first `most` lines, and how many there are besides. */
export function cut(lines: readonly string[], most: number, indent = ''): string[] {
  if (lines.length <= most) return [...lines];
  return [...lines.slice(0, most), `${indent}… and ${lines.length - most} more (--json has all)`];
}

/** An item by its name in Media today; `names` says what a missing one means. */
export function itemName({ item, now }: ItemChange, names: Detail['names']): string {
  if (now !== null) return now.path;
  return names === 'read' ? `${item} (not in Media any more)` : `${item} (its name is not known)`;
}

const placesText = (places: number | null): string =>
  places === null ? 'number of places not known' : `at ${counted(places, 'place')}`;

const versionsText = (versions: Versions): string =>
  versions.map(({ version, places }) => `version ${version} ${placesText(places)}`).join(' and ') || 'none';

const bothSides = ({ live, preview }: ItemChange): string =>
  `on live ${versionsText(live)}, in the preview ${versionsText(preview)}`;

function replacedText(change: ItemChange): string {
  const { live, preview, replaced } = change;
  const where = placesText(replaced);
  const [from, to] = [live[0], preview[0]];
  const isPlain = live.length === 1 && preview.length === 1 && from && to;
  if (isPlain) return `replaced, version ${from.version} → ${to.version} ${where}`;
  return `another version ${where}: ${bothSides(change)}`;
}

function changeText(change: ItemChange): string {
  switch (change.change) {
    case 'removed':
      return `gone from the page; on live ${versionsText(change.live)}`;
    case 'added':
      return `added, ${versionsText(change.preview)}`;
    case 'fewer':
      return `at fewer places: ${bothSides(change)}`;
    case 'more':
      return `at more places: ${bothSides(change)}`;
    case 'replaced':
      return replacedText(change);
    case 'other-versions':
      return `other versions, and which place has which is not certain: ${bothSides(change)}`;
    default:
      return `${change.change as string}: ${bothSides(change)}`;
  }
}

/** Losses first, so that a long list is never cut before them. */
const ITEM_ORDER = ['removed', 'fewer', 'replaced', 'other-versions', 'more', 'added'];
const FILE_ORDER = ['removed', 'changed', 'added'];

const inOrder = <T extends { change: string }>(changes: readonly T[], order: readonly string[]): T[] =>
  [...changes].sort((a, b) => order.indexOf(a.change) - order.indexOf(b.change));

function itemLines({ items }: Difference, names: Detail['names']): string[] {
  return inOrder(items.changes, ITEM_ORDER).map(
    (change) => `${nounOf(change.kind)} ${itemName(change, names)}: ${changeText(change)}`,
  );
}

const ITEMS_NOT_COMPARED: Readonly<Record<Exclude<Difference['items']['state'], 'compared'>, string>> = {
  'record-missing': 'the record of their places is gone',
  'record-unreadable': 'the record of their places is damaged',
  'binding-unreadable': 'what the page records of them is damaged',
};

function itemNotes({ items }: Difference): string[] {
  const notes: string[] = [];
  if (items.details === 'withheld' && items.count > 0) {
    notes.push(`${counted(items.count, 'item')} of Media differ${items.count === 1 ? 's' : ''}; ${NOT_NAMED}`);
  }
  if (items.state !== 'compared') {
    const why = ITEMS_NOT_COMPARED[items.state] ?? items.state;
    notes.push(`Not known: other changes of pictures and files of Media (${why})`);
  }
  return notes;
}

const fileSize = (file: FileChange['live']): string => (file === null ? 'size not known' : sizeText(file.bytes));

function fileText({ change, live, preview }: FileChange): string {
  if (change === 'removed') return `gone from the page (${fileSize(live)})`;
  if (change === 'added') return `added (${fileSize(preview)})`;
  return `other content (${fileSize(live)} → ${fileSize(preview)})`;
}

const besides = ({ companionOf }: FileChange): string => (companionOf === null ? '' : `, prepared for ${companionOf}`);

const fileLines = ({ files }: Difference): string[] =>
  inOrder(files.changes, FILE_ORDER).map((file) => `data file ${file.name}${besides(file)}: ${fileText(file)}`);

function fileNotes({ files }: Difference): string[] {
  if (files.state !== 'compared') return ['Not known: changes of data files (the record of one is damaged)'];
  if (files.details === 'shown' || files.count === 0) return [];
  return [`${counted(files.count, 'data file')} differ${files.count === 1 ? 's' : ''}; ${NOT_NAMED}`];
}

const PICTURE_FILES: Readonly<Record<Difference['pictureFiles'], string | null>> = {
  same: null,
  fewer: 'Fewer stored picture files than on live: a picture of the source may be gone',
  differ: 'Other stored picture files than on live (pictures of the source have no names)',
  'not-known': 'Not known: whether pictures of the source differ',
};

const OTHER_NOTES: Readonly<Record<Difference['other'], string | null>> = {
  none: 'The stored page is the same',
  differs: 'Something else differs, such as the text',
  'not-known': 'Not known: whether something else differs, such as the text',
};

function inputsNote({ sameInputs }: Difference, codeWaits: boolean): string | null {
  if (!sameInputs) return null;
  const made = 'Made from the same source and the same versions of data and items';
  return codeWaits ? `${made}: the new code alone makes the difference` : made;
}

const isText = (line: string | null | undefined): line is string => typeof line === 'string';

export interface DifferenceContext {
  names: Detail['names'];
  /** New code waits in the preview (`code-waits`). */
  codeWaits: boolean;
}

/** The named changes of a page, and the notes about the rest. */
export function differenceLines(
  difference: Difference,
  { names, codeWaits }: DifferenceContext,
): { named: string[]; notes: string[] } {
  const notes = [
    ...itemNotes(difference),
    ...fileNotes(difference),
    PICTURE_FILES[difference.pictureFiles],
    OTHER_NOTES[difference.other],
    difference.other === 'none' ? null : inputsNote(difference, codeWaits),
  ];
  return { named: [...itemLines(difference, names), ...fileLines(difference)], notes: notes.filter(isText) };
}

// How one page differs, for `foliwake release diff`: its pictures and files by name and version, and the rest of what
// the server tells. What is not known is said as such, never left out as if there were nothing.
import { sizeText } from '../files/transfer-text.js';
import { nounOf } from '../media/item-kinds.js';
import { textOf, wordsOf } from '../release-diff/known-codes.js';
import type { MovedFile } from '../release-diff/moved-files.js';
import type { ChangedPage, Detail } from '../release-diff/read-diff.js';

export type Difference = NonNullable<ChangedPage['difference']>;
export type ItemChange = Difference['items']['changes'][number];
type FileChange = Difference['files']['changes'][number];
type Versions = ItemChange['live'];
type Listed = Pick<Difference['items' | 'files'], 'details' | 'count'>;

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
  return names === 'read' ? `${item} (not in Media any more, or not open to you)` : `${item} (its name is not known)`;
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

const ITEM_CHANGES: Readonly<Record<ItemChange['change'], (change: ItemChange) => string>> = {
  removed: ({ live }) => `gone from the page; on live ${versionsText(live)}`,
  added: ({ preview }) => `added, ${versionsText(preview)}`,
  fewer: (change) => `at fewer places: ${bothSides(change)}`,
  more: (change) => `at more places: ${bothSides(change)}`,
  replaced: replacedText,
  'other-versions': (change) => `other versions, and which place has which is not certain: ${bothSides(change)}`,
};

const changeText = (change: ItemChange): string =>
  wordsOf(ITEM_CHANGES, change.change, (shown) => (each) => `${shown}: ${bothSides(each)}`)(change);

/** Losses first, of items and files together, so that a long list is never cut before them; an unknown change next. */
const CHANGE_ORDER = ['removed', 'fewer', 'unknown', 'replaced', 'changed', 'other-versions', 'more', 'moved', 'added'];

const rankOf = (change: string): number => CHANGE_ORDER.indexOf(CHANGE_ORDER.includes(change) ? change : 'unknown');

/** A named change with its line. */
interface NamedLine {
  change: string;
  line: string;
}

const itemLines = ({ items }: Difference, names: Detail['names']): NamedLine[] =>
  items.changes.map((change) => ({
    change: change.change,
    line: `${nounOf(change.kind)} ${itemName(change, names)}: ${changeText(change)}`,
  }));

const movedText = ({ path, version }: MovedFile): string =>
  `moved into Media with the same content, as ${path}, version ${version}`;

const ITEMS_NOT_COMPARED: Readonly<Record<Exclude<Difference['items']['state'], 'compared'>, string>> = {
  'record-missing': 'the record of their places is gone',
  'record-unreadable': 'the record of their places is damaged',
  'binding-unreadable': 'what the page records of them is damaged',
};

/** How many differ when they are not listed, and why they are not. */
function withheldNotes({ details, count }: Listed, one: string, many: string): string[] {
  if (details === 'shown' || count === 0) return [];
  const why = textOf({ withheld: NOT_NAMED }, details);
  return [count === 1 ? `1 ${one} differs; ${why}` : `${count} ${many} differ; ${why}`];
}

function itemNotes({ items }: Difference): string[] {
  const withheld = withheldNotes(items, 'item of Media', 'items of Media');
  if (items.state === 'compared') return withheld;
  const why = textOf(ITEMS_NOT_COMPARED, items.state);
  return [...withheld, `Not known: other changes of pictures and files of Media (${why})`];
}

const fileSize = (file: FileChange['live']): string => (file === null ? 'size not known' : sizeText(file.bytes));

const FILE_CHANGES: Readonly<Record<FileChange['change'], (file: FileChange) => string>> = {
  removed: ({ live }) => `gone from the page (${fileSize(live)})`,
  added: ({ preview }) => `added (${fileSize(preview)})`,
  changed: ({ live, preview }) => `other content (${fileSize(live)} → ${fileSize(preview)})`,
};

const fileText = (file: FileChange): string => wordsOf(FILE_CHANGES, file.change, (shown) => () => shown)(file);

const besides = ({ companionOf }: FileChange): string => (companionOf === null ? '' : `, prepared for ${companionOf}`);

const fileLines = ({ files }: Difference, moved: readonly MovedFile[]): NamedLine[] =>
  files.changes.map((file) => {
    const now = file.companionOf === null ? moved.find(({ file: name }) => name === file.name) : undefined;
    return {
      change: now ? 'moved' : file.change,
      line: `data file ${file.name}${besides(file)}: ${now ? movedText(now) : fileText(file)}`,
    };
  });

const FILES_NOT_COMPARED = { unreadable: 'their list or the record of one is damaged' };

function fileNotes({ files }: Difference): string[] {
  const withheld = withheldNotes(files, 'data file', 'data files');
  if (files.state === 'compared') return withheld;
  return [...withheld, `Not known: changes of data files (${textOf(FILES_NOT_COMPARED, files.state)})`];
}

const PICTURE_FILES: Readonly<Record<Difference['pictureFiles'], string | null>> = {
  same: null,
  fewer: 'Fewer stored picture files than on live: a picture may be gone',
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

const isText = (line: string | null): line is string => typeof line === 'string';

export interface DifferenceContext {
  names: Detail['names'];
  /** New code waits in the preview (`code-waits`). */
  codeWaits: boolean;
  /** The files of this page that only moved into Media. */
  moved: readonly MovedFile[];
}

/** The named changes of a page, and the notes about the rest. */
export function differenceLines(
  difference: Difference,
  { names, codeWaits, moved }: DifferenceContext,
): { named: string[]; notes: string[] } {
  const notes = [
    ...itemNotes(difference),
    ...fileNotes(difference),
    wordsOf(PICTURE_FILES, difference.pictureFiles, (shown) => `Stored picture files: ${shown}`),
    wordsOf(OTHER_NOTES, difference.other, (shown) => `The rest of the page: ${shown}`),
    difference.other === 'none' ? null : inputsNote(difference, codeWaits),
  ];
  const changes = [...itemLines(difference, names), ...fileLines(difference, moved)];
  const named = changes.sort((a, b) => rankOf(a.change) - rankOf(b.change)).map(({ line }) => line);
  return { named, notes: notes.filter(isText) };
}

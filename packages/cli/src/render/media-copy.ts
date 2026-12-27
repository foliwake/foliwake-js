// The text of `foliwake asset export` and `foliwake asset import`.
import { sizeText } from '../files/transfer-text.js';
import type { ExportReport, MissingPicture } from '../media/export-pictures.js';
import { type ExportList, LIST_FILE } from '../media/export-list.js';
import type { Decision, State, Word } from '../media/import-plan.js';
import { bytesToSend } from '../media/import-pictures.js';

const counted = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

export function fetchLine({ items, files, here }: ExportReport, toFetch: number, bytes: number): string {
  const all = files === items ? counted(files, 'picture') : `${counted(items, 'item')}, ${counted(files, 'picture')}`;
  const there = here === 0 ? '' : `${here} here already, `;
  return `${all}: ${there}${toFetch} to fetch (${sizeText(bytes)}).`;
}

export const missingLine = ({ name, version, problem }: MissingPicture): string =>
  `${name}, version ${version}: not exported. ${problem}`;

const LEFT_NAMED = 10;

function leftLine(files: readonly string[]): string {
  const named = files.slice(0, LEFT_NAMED).join(', ');
  const more = files.length > LEFT_NAMED ? `, and ${files.length - LEFT_NAMED} more` : '';
  return `Of an earlier export, no longer in the list, and left as they are: ${named}${more}.`;
}

function changedLine(changed: number, takenAt: string): string {
  const what = changed === 1 ? '1 item' : `${changed} items`;
  return (
    `The catalog changed during the export (${what}). The export is the catalog as it was at ${takenAt}, whole; ` +
    'the same command again brings it up to date.'
  );
}

export function exportLines(report: ExportReport): string[] {
  const {
    files,
    here,
    fetched,
    bytes,
    missing,
    folder,
    takenAt = '',
    earlierVersions,
    changedSince,
    leftOver,
  } = report;
  const sums = `${fetched} fetched (${sizeText(bytes)}), ${here} here already`;
  const have = missing.length === 0 ? counted(files, 'picture') : `${files - missing.length} of ${files} pictures`;
  return [
    `${have} in ${folder}: ${sums}. The list is ${LIST_FILE}.`,
    ...(missing.length > 0 ? [`${counted(missing.length, 'picture')} missing, named above and in the list.`] : []),
    ...(earlierVersions > 0
      ? [`${counted(earlierVersions, 'earlier version')} not exported; --all-versions takes them too.`]
      : []),
    ...(leftOver.length > 0 ? [leftLine(leftOver)] : []),
    ...(changedSince ? [changedLine(changedSince, takenAt)] : []),
  ];
}

const STATE_TEXT: Readonly<Record<State, string>> = {
  new: 'new',
  unfinished: 'begun by an earlier import, to be finished',
  'new-version': 'another picture there, gets a new version',
  words: 'there with the same picture, gets the words of the list',
  there: 'there already with the same picture',
  different: 'another picture under that name, left alone',
  refused: 'refused',
};

const WORD_TEXT: Readonly<Record<Word, string>> = { title: 'title', alt: 'alt text', tags: 'tags' };

const wordsText = (words: readonly Word[]): string => words.map((word) => WORD_TEXT[word]).join(', ');

/** So many new items are named in a plan; --json has all. */
const NEW_NAMED = 20;

/** An item that somebody should look at: all but a new one or one that is there as listed. */
function detailLines({ item, state, why, code, notes, differs }: Decision): string[] {
  const reason = why === undefined ? '' : ` (${code === undefined ? '' : `${code}: `}${why})`;
  const other = differs.length === 0 ? [] : [`other ${wordsText(differs)} in the site, left as it is`];
  const said = [...other, ...notes];
  const isPlain = (state === 'new' || state === 'there') && said.length === 0;
  return isPlain ? [] : [`  ${item.name}: ${STATE_TEXT[state]}${reason}`, ...said.map((note) => `    ${note}`)];
}

function newLines(decisions: readonly Decision[]): string[] {
  const names = decisions
    .filter(({ state, notes }) => state === 'new' && notes.length === 0)
    .map(({ item }) => item.name);
  const more = names.length > NEW_NAMED ? [`  … and ${names.length - NEW_NAMED} more new ones`] : [];
  return [...names.slice(0, NEW_NAMED).map((name) => `  ${name}: ${STATE_TEXT.new}`), ...more];
}

function countLines(decisions: readonly Decision[]): string[] {
  const states = Object.keys(STATE_TEXT) as State[];
  return states.flatMap((state) => {
    const count = decisions.filter((each) => each.state === state).length;
    return count === 0 ? [] : [`${String(count).padStart(5)}  ${STATE_TEXT[state]}`];
  });
}

const HINTS: readonly { applies: (decisions: readonly Decision[]) => boolean; text: string }[] = [
  {
    applies: (decisions) => decisions.some(({ state }) => state === 'different'),
    text: '--new-versions makes the pictures of the export new versions of the items that show others.',
  },
  {
    applies: (decisions) => decisions.some(({ differs }) => differs.length > 0),
    text: '--set-texts gives the items that are there the title, alt text and tags of the list.',
  },
];

const LOST = 'The times and authors of the old catalog do not come along: the server notes its own.';

export function planLines(list: ExportList, decisions: readonly Decision[]): string[] {
  const { items, site, server, takenAt } = list;
  const hasWork = decisions.some(({ work }) => work !== null);
  return [
    `Plan for ${counted(items.length, 'item')} of site ${site} on ${server}, exported ${takenAt}:`,
    ...newLines(decisions),
    ...decisions.flatMap(detailLines),
    ...countLines(decisions),
    ...HINTS.filter(({ applies }) => applies(decisions)).map(({ text }) => text),
    ...(hasWork ? [`At most ${sizeText(bytesToSend(decisions))} to send. ${LOST}`] : []),
  ];
}

const DONE_TEXT: Partial<Record<State, string>> = {
  new: 'added',
  unfinished: 'finished',
  'new-version': 'has a new version',
  words: 'has the words of the list',
};

export function doneLine({ item, state, work }: Decision, sent: number): string {
  const versions = state === 'new' && work!.versions.length > 1 ? `, ${work!.versions.length} versions` : '';
  const bytes = work!.versions.length === 0 ? '' : ` (${sent === 0 ? 'nothing sent' : `${sizeText(sent)} sent`})`;
  return `${item.name}: ${DONE_TEXT[state]}${versions}${bytes}`;
}

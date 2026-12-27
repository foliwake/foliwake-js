// The text of `foliwake asset export` and `foliwake asset import`.
import { sizeText } from '../files/transfer-text.js';
import type { ExportReport } from '../media/export-pictures.js';
import { type ExportList, LIST_FILE } from '../media/export-list.js';
import { type Decision, type State, formerNamesOf } from '../media/import-plan.js';
import { type ImportedItem, bytesToSend } from '../media/import-pictures.js';

const pictures = (count: number): string => `${count} picture${count === 1 ? '' : 's'}`;

export const fetchLine = (count: number, bytes: number): string => `${pictures(count)} to fetch, ${sizeText(bytes)}.`;

export function exportLines({ finished, folder, missing, ...report }: ExportReport): string[] {
  const lost = missing.map((name) => `${name}: the server does not have this picture any more, or a damaged one.`);
  if (finished) {
    const without = missing.length === 0 ? '' : ` ${missing.length} missing, marked in the list.`;
    const have = pictures(report.pictures - missing.length);
    return [...lost, `${have} in ${folder}, with the list ${LIST_FILE}.${without}`];
  }
  return [
    ...lost,
    `Not finished: ${pictures(missing.length)} of ${report.pictures} missing. The others are in ${folder}.unfinished.`,
    'Replace the missing ones on the server and run the command again, or finish without them: --accept-missing.',
  ];
}

const STATE_TEXT: Readonly<Record<State, string>> = {
  new: 'new',
  unfinished: 'begun by an earlier import, to be finished',
  there: 'there already with the same picture',
  different: 'another picture under that name, left alone',
  refused: 'cannot be imported',
};

/** So many new items are named in a plan; --json has all. */
const NEW_NAMED = 20;

/** So many former names are written out for one picture; --json has all. */
const FORMER_NAMED = 5;

function formerLines(decision: Decision): string[] {
  const names = formerNamesOf(decision);
  if (names.length === 0) return [];
  const more = names.length > FORMER_NAMED ? ` and ${names.length - FORMER_NAMED} more (all with --json)` : '';
  return [`also found as ${names.slice(0, FORMER_NAMED).join(', ')}${more}`];
}

function detailLines(decision: Decision): string[] {
  const { item, state, why, notes } = decision;
  const said = [...(why === undefined ? [] : [why]), ...formerLines(decision), ...notes];
  const isPlain = (state === 'new' || state === 'there') && said.length === 0;
  return isPlain ? [] : [`  ${item.name}: ${STATE_TEXT[state]}`, ...said.map((line) => `    ${line}`)];
}

function newLines(decisions: readonly Decision[]): string[] {
  const isPlain = (each: Decision) => each.state === 'new' && each.notes.length + formerNamesOf(each).length === 0;
  const plain = decisions.filter(isPlain);
  const more = plain.length > NEW_NAMED ? [`  … and ${plain.length - NEW_NAMED} more new ones`] : [];
  return [...plain.slice(0, NEW_NAMED).map(({ item }) => `  ${item.name}: ${STATE_TEXT.new}`), ...more];
}

function countLines(decisions: readonly Decision[]): string[] {
  return (Object.keys(STATE_TEXT) as State[]).flatMap((state) => {
    const count = decisions.filter((each) => each.state === state).length;
    return count === 0 ? [] : [`${String(count).padStart(5)}  ${STATE_TEXT[state]}`];
  });
}

export function planLines({ items, site, server, takenAt }: ExportList, decisions: readonly Decision[]): string[] {
  const bytes = bytesToSend(decisions);
  return [
    `Plan for ${pictures(items.length)} of site ${site} on ${server}, exported ${takenAt}:`,
    ...newLines(decisions),
    ...decisions.flatMap(detailLines),
    ...countLines(decisions),
    ...(bytes === 0
      ? []
      : [`The pictures to add have ${sizeText(bytes)}. The server notes its own times and authors.`]),
  ];
}

export const doneLine = ({ name, sent }: ImportedItem): string =>
  `${name}: imported (${sent === 0 ? 'nothing sent' : `${sizeText(sent)} sent`})`;

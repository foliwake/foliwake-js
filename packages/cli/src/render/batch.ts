// The text of `foliwake asset send`: what a person approves, and what became of it.
import { sizeText } from '../files/transfer-text.js';
import { type BatchState, type CheckedEntry, isToBeSent } from '../media/batch-check.js';
import type { BatchList, NewEntry } from '../media/batch-list.js';
import { isReplacing } from '../media/batch-list.js';
import { type Outcome, bytesToSend } from '../media/batch-send.js';
import type { JudgedDraft } from '../media/draft-states.js';
import { usageCount, usedLines } from './usage.js';

export const pictures = (count: number): string => `${count} picture${count === 1 ? '' : 's'}`;

function stateText({ entry, state }: CheckedEntry): string {
  if (state === 'there') return 'there already, nothing is sent';
  if (state === 'refused') return 'refused';
  const size = sizeText(entry.bytes);
  return entry.replaces === null ? `new, ${size}` : `replaces version ${entry.replaces.version}, ${size}`;
}

/** Quoted, so that a line end in a word does not look like another line of the plan. */
function wordLines({ title, alt, tags }: NewEntry): string[] {
  return [
    ...(title === null ? [] : [`title: ${JSON.stringify(title)}`]),
    ...(alt === null ? [] : [`alt text: ${JSON.stringify(alt)}`]),
    ...(tags.length === 0 ? [] : [`tags: ${JSON.stringify(tags)}`]),
  ];
}

function detailLines(checked: CheckedEntry): string[] {
  const { entry, usage, why, notes } = checked;
  const words = isReplacing(entry) || !isToBeSent(checked) ? [] : wordLines(entry);
  const used = usage === undefined ? [] : [usageCount(usage), ...usedLines(usage)];
  return [...(why === undefined ? [] : [why]), ...words, ...used, ...notes];
}

const COUNTED: Readonly<Record<BatchState, string>> = {
  new: 'new',
  replace: 'to replace another picture',
  there: 'there already',
  refused: 'refused',
};

function countLine(all: readonly CheckedEntry[]): string {
  const counts = (Object.keys(COUNTED) as BatchState[]).map((state) => {
    return [all.filter((each) => each.state === state).length, COUNTED[state]] as const;
  });
  const said = counts.filter(([count]) => count > 0).map(([count, what]) => `${count} ${what}`);
  const isStopped = all.some(({ state }) => state === 'refused');
  return `${said.join(', ')}${isStopped ? '' : `; at most ${sizeText(bytesToSend(all))} to send`}.`;
}

export function batchLines({ site, server, takenAt }: BatchList, all: readonly CheckedEntry[]): string[] {
  return [
    `${pictures(all.length)} for site ${site} on ${server}, listed ${takenAt}:`,
    ...all.flatMap((checked) => [
      `  ${checked.entry.name}: ${stateText(checked)}`,
      ...detailLines(checked).map((line) => `    ${line}`),
    ]),
    countLine(all),
  ];
}

export const passedOverLine = ({ file, state, says }: JudgedDraft): string =>
  `Not in the list: ${file}: ${state.replace('-', ' ')}: ${says}`;

const OUTCOME_TEXT: Readonly<Record<Outcome, string>> = {
  done: 'done',
  there: 'there already',
  failed: 'failed',
  'not-tried': 'not tried',
  'not-confirmed': 'not confirmed',
};

interface Told {
  name: string;
  outcome?: Outcome;
  confirmed?: boolean;
}

/** How many ended how; those that are not in the catalog, as far as anybody can say, with their names. */
export function endLines(items: readonly Told[]): string[] {
  return (Object.keys(OUTCOME_TEXT) as Outcome[]).flatMap((outcome) => {
    const told = items.filter((item) => item.outcome === outcome);
    if (told.length === 0) return [];
    const isGood = outcome === 'done' || outcome === 'there';
    if (!isGood) return [`${told.length} ${OUTCOME_TEXT[outcome]}: ${told.map(({ name }) => name).join(', ')}`];
    const isSeen = told.every(({ confirmed }) => confirmed);
    return [`${told.length} ${OUTCOME_TEXT[outcome]}${isSeen ? '' : ', not confirmed by a last look'}`];
  });
}

export const sentLine = (name: string, outcome: 'done' | 'there', sent: number): string =>
  `${name}: ${OUTCOME_TEXT[outcome]} (${sent === 0 ? 'nothing sent' : `${sizeText(sent)} sent`})`;

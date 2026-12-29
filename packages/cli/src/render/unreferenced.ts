// The text of `foliwake asset unused`: which pages were checked, the items none of them names, and what nobody looked
// at. It never says that an item may go, and names no command that takes one away.
import { targetFlagsOf } from '../media/restore-command.js';
import {
  type Candidate,
  type CheckedFiles,
  type CheckedRelease,
  NEW_DAYS,
  type UnreferencedReport,
  hasPages,
  isCut,
  isUnread,
  toldItems,
} from '../media/unreferenced.js';
import { COMMAND } from '../settings.js';
import { sizeOf, tableLines } from './media.js';
import { NOT_PROVEN, count, elsewhereLines, firstOf, unprovenLines, unreadLine } from './usage.js';

const NOTHING_FOUND = 'No references found in the checked pages';

function releaseLine(name: string, { state, release, pages }: CheckedRelease): string {
  if (state === 'none') return `  ${name}: there is none yet`;
  if (state === 'unread') return `  ${name}: could not be read (${release})`;
  return `  ${name}: ${count(pages ?? 0, 'page')}`;
}

function workingLines(working: CheckedFiles): string[] {
  if (working.state === 'unread') return [`  working files here: not looked at, ${working.why.replace(/\.$/, '')}`];
  const { pages, unread, unproven } = working;
  const read = `  working files here: ${count(pages, 'page')}${unproven === null ? '' : `, ${NOT_PROVEN}`}`;
  return unread.length === 0 ? [read] : [`${read}, and not read:`, ...firstOf(unread.map(unreadLine)).map(indented)];
}

const indented = (line: string): string => `  ${line}`;

function checkedLines({ site, checked }: UnreferencedReport): string[] {
  const { live, preview, working } = checked;
  return [
    `Checked pages of site ${site}:`,
    releaseLine('live', live),
    releaseLine('preview', preview),
    ...workingLines(working),
    ...(working.state === 'read' ? elsewhereLines(working.elsewhere).map(indented) : []),
  ];
}

/** Why there is no list at all; null: there is one. */
function whyNoList({ checked }: UnreferencedReport): string | null {
  const { live, preview } = checked;
  const unread = Object.entries({ 'the live site': live, 'the preview': preview }).filter(([, each]) => isUnread(each));
  if (unread.length > 0) {
    const names = unread.map(([name]) => name).join(' and ');
    return `No list: ${names} could not be read, and any item may be used there.`;
  }
  if (hasPages(checked)) return null;
  return 'No list: the site has no page yet, live or in the preview, so no pages were checked.';
}

/** What keeps the list from being a whole or a sure one. */
function doubtLines(report: UnreferencedReport): string[] {
  const { working } = report.checked;
  const unknown = working.state === 'read' ? working.unknownNames : [];
  return [
    ...workingDoubts(working),
    ...(isCut(report) ? [cutLine(report)] : []),
    ...(unknown.length === 0 ? [] : [unknownLine(unknown)]),
  ];
}

function workingDoubts(working: CheckedFiles): string[] {
  const isAllRead = working.state === 'read' && working.unread.length === 0;
  return [
    ...(isAllRead ? [] : ['Not all working files here were read, so they may name an item below.']),
    ...(working.state === 'read' ? unprovenLines(working.unproven) : []),
  ];
}

const cutLine = (report: UnreferencedReport): string =>
  `This list is cut: ${report.total} items are on no page of the site, and the server names the ${toldItems(report)} ` +
  'with the oldest current version. Narrow it with --folder, --type or --tag.';

const unknownLine = (names: readonly string[]): string =>
  `${count(names.length, 'name')} in the working files here ${names.length === 1 ? 'leads' : 'lead'} to no item, and ` +
  `what was meant may be listed below. \`${COMMAND} asset check\` tells where.`;

const rowOf = ({ path, kind, original, current }: Candidate): string[] => [
  path,
  original === null ? kind : `${kind} (${original})`,
  sizeOf(current.bytes),
  current.at.slice(0, 10),
];

function listLines({ candidates }: UnreferencedReport): string[] {
  if (candidates.length === 0) return [];
  const rows = tableLines(candidates.map(rowOf)).map(indented);
  const older = rows.filter((_, at) => !candidates[at]!.isNew);
  const newer = rows.filter((_, at) => candidates[at]!.isNew);
  const heading = `New, with a current version of the last ${NEW_DAYS} days: the page may not be previewed yet`;
  return [...older, ...(newer.length === 0 ? [] : [...(older.length === 0 ? [] : ['']), `${heading}:`, ...newer])];
}

function headingLine(report: UnreferencedReport): string {
  const { candidates, total } = report;
  if (candidates.length === 0 && isCut(report)) {
    const told = toldItems(report);
    return `The working files here name all ${told} items that the server named. ${total! - told} more were not told.`;
  }
  if (candidates.length === 0) return `${NOTHING_FOUND}: no such item.`;
  const order = candidates.length === 1 ? '' : ', the largest first';
  return `${NOTHING_FOUND}: ${count(candidates.length, 'item')}${order}`;
}

const sumLine = ({ bytes }: UnreferencedReport): string =>
  `Current versions together: ${sizeOf(bytes)}. That is not the space they take: earlier versions are not counted, ` +
  'and two items may have the same file.';

const NOT_LOOKED_AT =
  'Not looked at: data fields, collection and model files, narration files, the code of the site, branch previews, ' +
  'sources that were never previewed, drafts of other people, former releases. An item may be used there, or by an ' +
  'address that somebody wrote by hand.';

function closerLine({ site, server }: UnreferencedReport): string {
  return `To look closer at one: \`${COMMAND} asset usage <name> ${targetFlagsOf({ site, origin: server })}\``;
}

/** The whole answer. */
export function unreferencedLines(report: UnreferencedReport): string[] {
  const checked = checkedLines(report);
  const why = whyNoList(report);
  if (why !== null) return [...checked, '', why];
  const isEmpty = report.candidates.length === 0;
  const doubts = doubtLines(report);
  return [
    ...checked,
    '',
    ...doubts,
    ...(doubts.length === 0 ? [] : ['']),
    headingLine(report),
    ...listLines(report),
    ...(isEmpty ? [] : ['', sumLine(report)]),
    '',
    NOT_LOOKED_AT,
    ...(isEmpty ? [] : [closerLine(report)]),
  ];
}

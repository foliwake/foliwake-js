// The warnings of `foliwake release diff`, by what they are about: what pages would lose stands first and is named.
import type { ChangedPage, Detail, Warning } from '../release-diff/read-diff.js';
import type { ReleaseDiff } from '../release-diff/release-diff.js';
import { type Difference, type ItemChange, counted, cut, itemName } from './release-diff-items.js';

const MOST_PAGES = 10;
const MOST_NAMES = 5;

/** The codes about a page, in the order they are shown, with their headings. */
const PAGE_WARNINGS: ReadonlyArray<[Warning['code'], string]> = [
  ['PAGE_LOST_PICTURES', 'Pictures of Media at fewer places than on live, or gone'],
  ['PAGE_LOST_FILES', 'Files at fewer places than on live, or gone'],
  ['PAGE_FEWER_PICTURE_FILES', 'Fewer stored picture files than on live: a picture of the source may be gone'],
  ['PAGE_BECOMES_PART', 'Pages of live that are a header or footer in the preview: their public address goes'],
  ['PART_BECOMES_PAGE', 'Headers and footers of live that are pages in the preview: they get a public address'],
  ['PAGE_NOT_COMPARED', 'Not compared in full: more may differ than is listed'],
];

const isLoss = ({ change }: { change: string }): boolean => change === 'removed' || change === 'fewer';

type NamesOf = (difference: Difference, names: Detail['names']) => string[];

const lostItems = (difference: Difference, names: Detail['names'], isWanted: (change: ItemChange) => boolean) =>
  difference.items.changes.filter((change) => isLoss(change) && isWanted(change)).map((each) => itemName(each, names));

const lostPictures: NamesOf = (difference, names) => lostItems(difference, names, ({ kind }) => kind === 'image');

const lostFiles: NamesOf = (difference, names) => [
  ...lostItems(difference, names, ({ kind }) => kind !== 'image'),
  ...difference.files.changes.filter(isLoss).map(({ name }) => name),
];

const LOST: Partial<Record<Warning['code'], NamesOf>> = {
  PAGE_LOST_PICTURES: lostPictures,
  PAGE_LOST_FILES: lostFiles,
};

function namesText(names: readonly string[]): string {
  if (names.length === 0) return '';
  const more = names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : '';
  return `: ${names.slice(0, MOST_NAMES).join(', ')}${more}`;
}

const addressOf = (id: string, page: ChangedPage | undefined): string => (page ? `${page.path} (${id})` : id);

function pageWarningLine(id: string, code: Warning['code'], { detail }: ReleaseDiff): string {
  const page = detail.pages.find((candidate) => candidate.id === id);
  const lost = page?.difference ? (LOST[code]?.(page.difference, detail.names) ?? []) : [];
  return `    ${addressOf(id, page)}${namesText(lost)}`;
}

function linesOfCode(diff: ReleaseDiff, code: Warning['code'], heading: string): string[] {
  const ids = diff.detail.warnings.flatMap((warning) =>
    warning.code === code && warning.page !== null ? [warning.page] : [],
  );
  if (ids.length === 0) return [];
  const lines = ids.map((id) => pageWarningLine(id, code, diff));
  const most = diff.page === null ? MOST_PAGES : lines.length;
  return [`  ${heading} (${counted(ids.length, 'page')}):`, ...cut(lines, most, '    ')];
}

function generalText({ code }: Warning, { onlyLive }: ReleaseDiff): string {
  switch (code) {
    case 'PAGES_ONLY_ON_LIVE':
      return `Live has ${counted(onlyLive.length, 'page')} that the preview does not have`;
    case 'PARTS_NOT_KNOWN':
      return 'Which pages are headers and footers could not be read: a change of one changes every page that shows it';
    case 'PREVIEW_MOVED':
      return 'The preview is another release now than the one compared here';
    case 'LIVE_MOVED':
      return 'Live is another release now than the one compared here';
    default:
      return `${code} (this command does not know this warning)`;
  }
}

function generalLines(diff: ReleaseDiff): string[] {
  const known = new Set(PAGE_WARNINGS.map(([code]) => code));
  const others = diff.detail.warnings.filter(({ code, page }) => page === null || !known.has(code));
  return others.map((each) => `  ${generalText(each, diff)}${each.page === null ? '' : `: ${each.page}`}`);
}

export function warningLines(diff: ReleaseDiff): string[] {
  if (diff.detail.warnings.length === 0) return ['No warnings.'];
  const aboutPages = PAGE_WARNINGS.flatMap(([code, heading]) => linesOfCode(diff, code, heading));
  return ['Warnings', ...aboutPages, ...generalLines(diff)];
}

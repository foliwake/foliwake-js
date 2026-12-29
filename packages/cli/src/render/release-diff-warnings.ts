// The warnings of `foliwake release diff`, by what they are about: what pages would lose stands first and is named.
import { textOf, unknownCode, wordsOf } from '../release-diff/known-codes.js';
import type { ChangedPage, Detail, Warning } from '../release-diff/read-diff.js';
import type { ReleaseDiff } from '../release-diff/release-diff.js';
import { type Difference, type ItemChange, counted, cut, itemName } from './release-diff-items.js';
import { whenText } from './release-diff-when.js';

const MOST_LINES = 10;
const MOST_NAMES = 5;

/** The codes about a page, in the order they are shown, with their headings. */
const PAGE_WARNINGS: ReadonlyArray<[Warning['code'], string]> = [
  ['PAGE_LOST_PICTURES', 'Pictures of Media at fewer places than on live, or gone'],
  ['PAGE_LOST_FILES', 'Files at fewer places than on live, or gone'],
  ['PAGE_FEWER_PICTURE_FILES', 'Fewer stored picture files than on live: a picture may be gone'],
  ['PAGE_BECOMES_PART', 'Pages of live that become a header or footer: their public address goes'],
  ['PART_BECOMES_PAGE', 'Headers and footers of live that become pages of their own: they get a public address'],
  ['PAGE_NOT_COMPARED', 'Not compared in full: more may differ than is listed'],
];

const isLoss = ({ change }: { change: string }): boolean => change === 'removed' || change === 'fewer';

type NamesOf = (difference: Difference, names: Detail['names'], moved: ReadonlySet<string>) => string[];

const lostItems = (difference: Difference, names: Detail['names'], isWanted: (change: ItemChange) => boolean) =>
  difference.items.changes.filter((change) => isLoss(change) && isWanted(change)).map((each) => itemName(each, names));

const lostPictures: NamesOf = (difference, names) => lostItems(difference, names, ({ kind }) => kind === 'image');

const lostFiles: NamesOf = (difference, names, moved) => [
  ...lostItems(difference, names, ({ kind }) => kind !== 'image'),
  ...difference.files.changes
    .filter((file) => isLoss(file) && (file.companionOf !== null || !moved.has(file.name)))
    .map(({ name }) => name),
];

const LOST: Partial<Record<Warning['code'], NamesOf>> = {
  PAGE_LOST_PICTURES: lostPictures,
  PAGE_LOST_FILES: lostFiles,
};

function namesText(names: readonly string[], most: number): string {
  if (names.length === 0) return '';
  const more = names.length > most ? ` and ${names.length - most} more` : '';
  return `: ${names.slice(0, most).join(', ')}${more}`;
}

const addressOf = (id: string, page: ChangedPage | undefined): string => (page ? `${page.path} (${id})` : id);

type PageWarning = Warning & { page: string };

const isOfPage = (warning: Warning): warning is PageWarning => warning.page !== null;

/** `--page` cuts nothing. */
const mostOf = ({ page }: ReleaseDiff, most: number): number => (page === null ? most : Number.POSITIVE_INFINITY);

function pageWarningLine({ code, page: id, when }: PageWarning, diff: ReleaseDiff): string {
  const { pages, names } = diff.detail;
  const page = pages.find((candidate) => candidate.id === id);
  const moved = new Set(diff.movedToMedia.filter((file) => file.page === id).map(({ file }) => file));
  const lost = page?.difference ? (LOST[code]?.(page.difference, names, moved) ?? []) : [];
  return `    ${addressOf(id, page)}${namesText(lost, mostOf(diff, MOST_NAMES))}${whenText(when)}`;
}

function linesOfCode(diff: ReleaseDiff, code: Warning['code'], heading: string): string[] {
  const own = diff.detail.warnings.filter(isOfPage).filter((warning) => warning.code === code);
  if (own.length === 0) return [];
  const lines = own.map((warning) => pageWarningLine(warning, diff));
  return [`  ${heading} (${counted(own.length, 'page')}):`, ...cut(lines, mostOf(diff, MOST_LINES), '    ')];
}

type AddressGone = NonNullable<Detail['addressesGone']>[number];

const ADDRESS_KINDS: Readonly<Record<AddressGone['kind'], string>> = {
  index: 'query index',
  sitemap: 'sitemap',
  icon: 'site icon',
  plain: 'plain HTML of the home page',
};

const GONE_HOW: Readonly<Record<AddressGone['how'], string>> = {
  removed: 'live has it, and the result would not',
  closed: 'would ask for a token where the site applies access rules',
};

function addressesGoneLines(diff: ReleaseDiff): string[] {
  const lines = (diff.detail.addressesGone ?? []).map(
    ({ path, kind, how, when }) =>
      `    ${path} (${textOf(ADDRESS_KINDS, kind)}): ${textOf(GONE_HOW, how)}${whenText(when, ', ')}`,
  );
  return [
    '  Addresses of live, besides its pages, that would go or close:',
    ...cut(lines, mostOf(diff, MOST_LINES), '    '),
  ];
}

type GeneralText = (warning: Warning, diff: ReleaseDiff) => string[];

const GENERAL: Readonly<Record<string, GeneralText>> = {
  PUBLIC_ADDRESS_GONE: (_warning, diff) => addressesGoneLines(diff),
  ACCESS_RULES_DIFFER: ({ when }) => [
    `  The access rules are not those of live, so pages may close or open; which ones is not told${whenText(when)}`,
  ],
  PAGES_ONLY_ON_LIVE: (_warning, { onlyLive }) => [
    `  Live has ${counted(onlyLive.length, 'page')} that the preview does not have`,
  ],
  ADDRESSES_NOT_KNOWN: () => [
    '  Not known: which public addresses go, and which pages become a header or footer or stop being one',
  ],
  PARTS_NOT_KNOWN: () => [
    '  Which pages are headers and footers could not be read: a change of one may change the pages that name it',
  ],
  PREVIEW_MOVED: () => ['  The preview is another release now than the one compared here'],
  LIVE_MOVED: () => ['  Live is another release now than the one compared here'],
};

const unknownLines: GeneralText = ({ code, page, when }) => [
  `  ${unknownCode(code)}${page === null ? '' : `: page ${page}`}${whenText(when)}`,
];

function unknownPageLines(diff: ReleaseDiff): string[] {
  const shown = new Set<string>(PAGE_WARNINGS.map(([code]) => code));
  return diff.detail.warnings
    .filter((warning) => isOfPage(warning) && !shown.has(warning.code))
    .flatMap((warning) => unknownLines(warning, diff));
}

/** The warnings about the whole preview; beside a page alone they are told apart from its own. */
function generalLines(diff: ReleaseDiff): string[] {
  const lines = diff.detail.warnings
    .filter((warning) => !isOfPage(warning))
    .flatMap((warning) => wordsOf(GENERAL, warning.code, () => unknownLines)(warning, diff));
  if (diff.page === null || lines.length === 0) return lines;
  return ['  About the whole preview:', ...lines.map((line) => `  ${line}`)];
}

export function warningLines(diff: ReleaseDiff): string[] {
  if (diff.detail.warnings.length === 0) return ['No warnings.'];
  const aboutPages = PAGE_WARNINGS.flatMap(([code, heading]) => linesOfCode(diff, code, heading));
  return ['Warnings', ...aboutPages, ...unknownPageLines(diff), ...generalLines(diff)];
}

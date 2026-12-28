// The pages of `foliwake release diff`, in groups: what each is, where it is in the preview and on live, and how it
// differs.
import type { ChangedPage } from '../release-diff/read-diff.js';
import type { ReleaseDiff } from '../release-diff/release-diff.js';
import { counted, cut, differenceLines } from './release-diff-items.js';

const MOST_PAGES = 20;
const MOST_CHANGES = 10;

const GROUPS: ReadonlyArray<[ChangedPage['change'], string]> = [
  ['changed', 'Changed'],
  ['moved', 'Moved'],
  ['new', 'New'],
  ['role', 'Header or footer on one side only, stored page the same'],
  ['live-only', 'Only on live'],
];

/** The public address of a path; null when the channel has none, or the page may be a header or footer there. */
function publicAddress(base: string | null, path: string, isPart: boolean): string | null {
  if (base === null || isPart || !URL.canParse(base)) return null;
  return new URL(new URL(base).origin + path).href;
}

function addressLines(page: ChangedPage, { detail, addresses }: ReleaseDiff): string[] {
  const isPart = (side: 'preview' | 'live') => !detail.partsKnown || Boolean(page.shared?.[side]);
  const inPreview = page.change === 'live-only' ? null : page.path;
  const preview = inPreview && publicAddress(addresses.preview, inPreview, isPart('preview'));
  const live = page.livePath && publicAddress(addresses.live, page.livePath, isPart('live'));
  return [...(preview ? [`preview: ${preview}`] : []), ...(live ? [`live:    ${live}`] : [])];
}

function movedLines({ change, livePath, livePathTakenBy }: ChangedPage): string[] {
  if (change !== 'moved' && change !== 'live-only') return [];
  const taken = livePathTakenBy === null ? [] : [`In the preview another page is at ${livePath}: ${livePathTakenBy}`];
  return change === 'moved' ? [`Leaves ${livePath}`, ...taken] : taken;
}

type Shown = NonNullable<NonNullable<ChangedPage['shared']>['live']>;

const shownText = ({ slots, pages }: Shown, where: string): string =>
  `${slots.join(' and ')} of ${counted(pages, 'page')} ${where}`;

/** Which pages show a header or footer: a change of it changes those. */
function sharedLines({ shared }: ChangedPage): string[] {
  if (shared === null) return [];
  const sides = [
    ...(shared.preview ? [shownText(shared.preview, 'in the preview')] : []),
    ...(shared.live ? [shownText(shared.live, 'on live')] : []),
  ];
  return [`It is the ${sides.join(', the ')}`];
}

function differsLines({ difference }: ChangedPage, { detail, page }: ReleaseDiff): string[] {
  if (difference === null) return [];
  const codeWaits = detail.publication?.code === 'code-waits';
  const { named, notes } = differenceLines(difference, { names: detail.names, codeWaits });
  return [...cut(named, page === null ? MOST_CHANGES : named.length), ...notes];
}

/** A changed page whose stored page is the same differs by the HTML contract alone. */
const contractLines = ({ change, difference }: ChangedPage): string[] =>
  change === 'changed' && difference?.other === 'none' ? ['Only the HTML contract of the release is another'] : [];

const ROLE_NOTE = 'A publication of the page that names it, or of new code, changes its role; it is not sent by itself';

const roleLines = ({ change }: ChangedPage): string[] => (change === 'role' ? [ROLE_NOTE] : []);

function pageLines(page: ChangedPage, diff: ReleaseDiff): string[] {
  const title = page.title === null ? '' : `  ${page.title}`;
  const facts = [
    ...addressLines(page, diff),
    ...movedLines(page),
    ...sharedLines(page),
    ...differsLines(page, diff),
    ...contractLines(page),
    ...roleLines(page),
  ];
  return [`  ${page.path}${title}  (${page.id})`, ...facts.map((line) => `      ${line}`)];
}

function groupLines(heading: string, pages: readonly ChangedPage[], diff: ReleaseDiff): string[] {
  if (pages.length === 0) return [];
  const most = diff.page === null ? MOST_PAGES : pages.length;
  const left = pages.length - most;
  const more = left > 0 ? [`  … and ${left} more (--json has all)`] : [];
  const shown = pages.slice(0, most).flatMap((page) => pageLines(page, diff));
  return ['', `${heading} (${counted(pages.length, 'page')})`, ...shown, ...more];
}

const samePageText = (asked: string): string => `${asked} does not differ: the preview has it as live does.`;

export function pagesLines(diff: ReleaseDiff): string[] {
  const { pages } = diff.detail;
  if (pages.length === 0) return ['', diff.page === null ? 'No page differs.' : samePageText(diff.page.asked)];
  const known = new Set<string>(GROUPS.map(([change]) => change));
  const pagesOf = (change: string) => pages.filter((page) => page.change === change);
  const others = pages.filter(({ change }) => !known.has(change));
  return [
    ...GROUPS.flatMap(([change, heading]) => groupLines(heading, pagesOf(change), diff)),
    ...groupLines('Different in a way that this command does not know', others, diff),
  ];
}

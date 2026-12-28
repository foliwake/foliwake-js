// `foliwake release diff --page <address or id>`: the one page of the comparison that a person asked about. An address
// can stand for two pages: the preview may have another page there than live.
import type { CoreCaller } from '../core-types.js';
import { CoreFailure } from '../remote/core-failure.js';
import { type ChangedPage, type ReadDiff, type Warning, type WholeDiff, releaseChanged } from './read-diff.js';

/** The page asked about: the IDs it stands for among the pages that differ; none when the page does not differ. */
export interface AskedPage {
  asked: string;
  ids: string[];
}

interface Placed {
  id: string;
  path: string;
  livePath: string | null;
}

const isAsked = ({ id, path, livePath }: Placed, asked: string): boolean =>
  asked.startsWith('/') ? path === asked || livePath === asked : id === asked;

const unknownPage = (asked: string) =>
  new CoreFailure({
    code: 'PAGE_UNKNOWN',
    category: 'not_found',
    retryable: false,
    message: `Neither the preview nor live has a page ${asked}. Name its address (/lessons/signs) or its id.`,
  });

const PAGES_AT_ONCE = 200;

/** Whether one of the two compared releases has the page at all; nothing is concluded from any other release. */
async function exists(core: CoreCaller, site: string, compared: WholeDiff, asked: string): Promise<boolean> {
  const { preview, live } = compared;
  let cursor: string | null = null;
  do {
    const after: { cursor?: string } = cursor === null ? {} : { cursor };
    const answer = await core.pages.list({ site, preview, ...after, limit: PAGES_AT_ONCE });
    if (answer.preview !== preview || answer.live !== live) throw releaseChanged();
    if (answer.pages.some((page) => isAsked(page, asked))) return true;
    cursor = answer.pages.length === 0 ? null : answer.cursor;
  } while (cursor !== null);
  return false;
}

/** The page `asked` in the comparison; refused when the site has no such page. */
export async function findPage(core: CoreCaller, site: string, compared: WholeDiff, asked: string): Promise<AskedPage> {
  const ids = compared.detail.pages.filter((page) => isAsked(page, asked)).map(({ id }) => id);
  if (ids.length === 0 && !(await exists(core, site, compared, asked))) throw unknownPage(asked);
  return { asked, ids };
}

const isCompared = ({ difference }: ChangedPage): boolean =>
  difference === null || (difference.items.state === 'compared' && difference.files.state === 'compared');

/** The warnings that are no reason for an incomplete comparison; one that is unknown here may be a reason. */
const NO_GAP: ReadonlySet<string> = new Set<Warning['code']>([
  'PAGES_ONLY_ON_LIVE',
  'PUBLIC_ADDRESS_GONE',
  'ACCESS_RULES_DIFFER',
  'PREVIEW_MOVED',
  'LIVE_MOVED',
  'PAGE_LOST_PICTURES',
  'PAGE_LOST_FILES',
  'PAGE_FEWER_PICTURE_FILES',
  'PAGE_BECOMES_PART',
  'PART_BECOMES_PAGE',
]);

/** The warnings about the whole that say nothing of a page that is on both sides. */
const ABOUT_OTHERS: ReadonlySet<string> = new Set<Warning['code']>(['PAGES_ONLY_ON_LIVE', 'PUBLIC_ADDRESS_GONE']);

/** Whether everything that keeps the comparison from being complete is about pages other than `ids`. */
function isGapElsewhere({ diff, isExplained }: ReadDiff, ids: readonly string[]): boolean {
  const { partsKnown, addressesGone, warnings, pages } = diff.detail;
  const mayConcern = ({ code, page }: Warning): boolean => (page === null || ids.includes(page)) && !NO_GAP.has(code);
  const areCompared = pages.filter(({ id }) => ids.includes(id)).every(isCompared);
  return isExplained && partsKnown && addressesGone !== null && areCompared && !warnings.some(mayConcern);
}

/** The comparison with the details and the warnings of these pages alone; what a publication sends stays whole. */
export function narrowedTo(read: ReadDiff, { ids }: AskedPage): WholeDiff {
  const { diff } = read;
  const { detail } = diff;
  const pages = detail.pages.filter(({ id }) => ids.includes(id));
  const hasLiveOnly = pages.some(({ change }) => change === 'live-only');
  const isAbout = ({ code, page }: Warning): boolean =>
    page !== null ? ids.includes(page) : !ABOUT_OTHERS.has(code) || (code === 'PAGES_ONLY_ON_LIVE' && hasLiveOnly);
  const complete = detail.complete || isGapElsewhere(read, ids);
  return { ...diff, detail: { ...detail, pages, complete, warnings: detail.warnings.filter(isAbout) } };
}

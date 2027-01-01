// `foliwake release diff --page <address or id>`: the one page of the comparison that a person asked about. An address
// can stand for two pages: the preview may have another page there than live.
import type { CoreCaller } from '../core-types.js';
import { oneLine } from '../lib/plain-text.js';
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

const unknownPages = (missing: string[]) =>
  new CoreFailure({
    code: 'PAGE_UNKNOWN',
    category: 'not_found',
    retryable: false,
    message:
      missing.length === 1
        ? `Neither the preview nor live has a page ${missing[0]}. Name its address (/lessons/signs) or its id.`
        : `These pages are missing from both the preview and live: ${missing.join(', ')}.`,
  });

const PAGES_AT_ONCE = 200;

/** Check all names absent from the changes in one pass over the same two releases. */
export async function requireKnownPages(
  core: CoreCaller,
  site: string,
  { preview, live }: Pick<WholeDiff, 'preview' | 'live'>,
  names: string[],
): Promise<void> {
  const missing = new Set(names);
  if (!missing.size) return;
  let cursor: string | null = null;
  do {
    const after: { cursor?: string } = cursor === null ? {} : { cursor };
    const answer = await core.pages.list({ site, preview, ...after, limit: PAGES_AT_ONCE });
    if (answer.preview !== preview || answer.live !== live) throw releaseChanged();
    for (const { id, path, livePath } of answer.pages) {
      missing.delete(id);
      missing.delete(path);
      if (livePath !== null) missing.delete(livePath);
    }
    if (!missing.size) return;
    cursor = answer.pages.length === 0 ? null : answer.cursor;
  } while (cursor !== null);
  throw unknownPages([...missing].map(oneLine));
}

/** The page `asked` in the comparison; refused when the site has no such page. */
export async function findPage(core: CoreCaller, site: string, compared: WholeDiff, asked: string): Promise<AskedPage> {
  const ids = compared.detail.pages.filter((page) => isAsked(page, asked)).map(({ id }) => id);
  if (ids.length === 0) await requireKnownPages(core, site, compared, [asked]);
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

/** Whether everything that keeps the comparison from being complete is about pages other than `ids`. */
function isGapElsewhere({ diff, isExplained }: ReadDiff, ids: readonly string[]): boolean {
  const { partsKnown, addressesGone, warnings, pages } = diff.detail;
  const mayConcern = ({ code, page }: Warning): boolean => (page === null || ids.includes(page)) && !NO_GAP.has(code);
  const areCompared = pages.filter(({ id }) => ids.includes(id)).every(isCompared);
  return isExplained && partsKnown && addressesGone !== null && areCompared && !warnings.some(mayConcern);
}

/**
 * The comparison with the details of these pages alone. Warnings about the whole preview stay, except the one that is
 * about pages only on live when none of these is; what a publication sends stays whole.
 */
export function narrowedTo(read: ReadDiff, { ids }: AskedPage): WholeDiff {
  const { diff } = read;
  const { detail } = diff;
  const pages = detail.pages.filter(({ id }) => ids.includes(id));
  const hasLiveOnly = pages.some(({ change }) => change === 'live-only');
  const isAbout = ({ code, page }: Warning): boolean =>
    page !== null ? ids.includes(page) : code !== 'PAGES_ONLY_ON_LIVE' || hasLiveOnly;
  const complete = detail.complete || isGapElsewhere(read, ids);
  return { ...diff, detail: { ...detail, pages, complete, warnings: detail.warnings.filter(isAbout) } };
}

// `foliwake release diff --page <address or id>`: the one page of the comparison that a person asked about. An address
// can stand for two pages: the preview may have another page there than live.
import type { CoreCaller } from '../core-types.js';
import { CoreFailure } from '../remote/core-failure.js';
import type { ChangedPage, Warning, WholeDiff } from './read-diff.js';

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

/** Whether the preview or live has the page at all. */
async function exists(core: CoreCaller, about: { site: string; preview: string }, asked: string): Promise<boolean> {
  let cursor: string | null = null;
  do {
    const after: { cursor?: string } = cursor === null ? {} : { cursor };
    const answer = await core.pages.list({ ...about, ...after, limit: PAGES_AT_ONCE });
    if (answer.pages.some((page) => isAsked(page, asked))) return true;
    cursor = answer.pages.length === 0 ? null : answer.cursor;
  } while (cursor !== null);
  return false;
}

/** The page `asked` in the comparison; refused when the site has no such page. */
export async function findPage(
  core: CoreCaller,
  about: { site: string; preview: string },
  { detail }: WholeDiff,
  asked: string,
): Promise<AskedPage> {
  const ids = detail.pages.filter((page) => isAsked(page, asked)).map(({ id }) => id);
  if (ids.length === 0 && !(await exists(core, about, asked))) throw unknownPage(asked);
  return { asked, ids };
}

const isCompared = ({ difference }: ChangedPage): boolean =>
  difference === null || (difference.items.state === 'compared' && difference.files.state === 'compared');

/** The comparison with the details and the warnings of these pages alone; what a publication sends stays whole. */
export function narrowedTo(diff: WholeDiff, { ids }: AskedPage): WholeDiff {
  const { detail } = diff;
  const pages = detail.pages.filter(({ id }) => ids.includes(id));
  const hasLiveOnly = pages.some(({ change }) => change === 'live-only');
  const isAbout = ({ code, page }: Warning): boolean =>
    page === null ? code !== 'PAGES_ONLY_ON_LIVE' || hasLiveOnly : ids.includes(page);
  const complete = detail.complete || (detail.partsKnown && pages.every(isCompared));
  return { ...diff, detail: { ...detail, pages, complete, warnings: detail.warnings.filter(isAbout) } };
}

// New code goes live with a preview that the server prepares for it, and that one binds the versions of Media that are
// current then. So a picture that was replaced after somebody looked would go live unseen. Both previews are compared
// here by what the server tells of each beside the same live release: the items of Media with their versions and
// places, and the data files. The server does not tell them of a page that is not on live, nor to a caller who may not
// read them, and it tells nothing of a text that Media gives a picture.
import { failureOf } from './command-error.js';
import type { CoreCaller } from './core-types.js';
import { type RedirectChanges, redirectChangesIn } from './redirect-changes.js';
import { type ChangedPage, type ReadDiff, readDiff } from './release-diff/read-diff.js';

type Difference = NonNullable<ChangedPage['difference']>;

export interface PreviewContent {
  /** Page → its items and files beside live, in a form to compare; null: the server does not tell. */
  pages: ReadonlyMap<string, string | null>;
  redirects: RedirectChanges | null;
}

const isTold = ({ items, files }: Difference): boolean =>
  [items, files].every(({ state, details }) => state === 'compared' && details === 'shown');

function contentOf({ items, files }: Difference): string {
  const versions = items.changes.map(({ item, preview }) => {
    const places = preview.map(({ version, places: count }) => `${version}×${count}`);
    return `item ${item}: ${places.sort().join(' ')}`;
  });
  const data = files.changes.map(({ name, companionOf, preview }) =>
    JSON.stringify(['file', name, companionOf, preview?.sha256 ?? null]),
  );
  return [...versions, ...data].sort().join('\n');
}

/** A page that is not in the list is as on live. */
function pageContent(page: ChangedPage | undefined): string | null {
  if (page === undefined) return '';
  return page.difference !== null && isTold(page.difference) ? contentOf(page.difference) : null;
}

/** Null: the server is older than such answers. */
async function readOrOlder(core: CoreCaller, about: { site: string; preview: string }): Promise<ReadDiff | null> {
  try {
    return await readDiff(core, about);
  } catch (error) {
    if ((await failureOf(error)).coreError.code !== 'DETAIL_UNSUPPORTED') throw error;
    return null;
  }
}

/** What `preview` has on `pages`. */
export async function previewContent(
  core: CoreCaller,
  about: { site: string; preview: string },
  pages: readonly string[],
): Promise<PreviewContent> {
  const read = await readOrOlder(core, about);
  if (read === null) return { pages: new Map(pages.map((id) => [id, null])), redirects: null };
  const { detail } = read.diff;
  const rows = new Map(detail.pages.map((page) => [page.id, page]));
  const contents = pages.map((id) => [id, pageContent(rows.get(id))] as const);
  return { pages: new Map(contents), redirects: redirectChangesIn(detail) };
}

/** The pages of which nobody can say whether they stay as they were looked at. */
export const notTold = ({ pages }: PreviewContent): string[] =>
  [...pages].filter(([, content]) => content === null).map(([id]) => id);

/** The pages that were told in `reviewed` and are not known to be the same in `prepared`. */
export const changedSince = (reviewed: PreviewContent, prepared: PreviewContent): string[] =>
  [...reviewed.pages]
    .filter(([id, content]) => content !== null && prepared.pages.get(id) !== content)
    .map(([id]) => id);

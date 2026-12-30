// New code goes live with a preview that the server prepares for it, and that one binds the versions of Media that are
// current then. So a picture that was replaced after somebody looked would go live unseen. Both previews are compared
// here by what the server tells of each beside the same live release. Each kind is compared on its own: what is missing
// of one never hides a difference that is known. What of a page depends on more than its pictures and files (`other`,
// `sameInputs`) is left out. Texts that Media gives a picture are never told.
import { failureOf } from './command-error.js';
import type { CoreCaller } from './core-types.js';
import { type RedirectChanges, redirectChangesIn } from './redirect-changes.js';
import { type ChangedPage, type ReadDiff, readDiff } from './release-diff/read-diff.js';

type Difference = Pick<NonNullable<ChangedPage['difference']>, 'items' | 'files' | 'pictureFiles'>;
type Items = Difference['items'];
type Files = Difference['files'];
type ItemChange = Items['changes'][number];
type Places = ItemChange['live'];

export interface PreviewContent {
  /** Page → how it differs from live; null: the server tells nothing. */
  pages: ReadonlyMap<string, Difference | null>;
  /** The pages with fewer stored picture files than on live. */
  fewerPictures: ReadonlySet<string>;
  redirects: RedirectChanges | null;
}

const NO_CHANGE = { state: 'compared', details: 'shown', count: 0, changes: [] } as const;

/** What a page that is not in the list has: the same as on live. */
const AS_LIVE: Difference = {
  items: { ...NO_CHANGE, changes: [] },
  files: { ...NO_CHANGE, changes: [] },
  pictureFiles: 'same',
};

const isWhole = ({ state, details }: Items | Files): boolean => state === 'compared' && details === 'shown';

const isTold = (page: Difference | null): page is Difference =>
  page !== null && isWhole(page.items) && isWhole(page.files);

/** The same list in one order, to compare as text. */
const listed = (rows: readonly unknown[]): string => JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());

const versionsOf = (places: Places): string => listed(places.map(({ version }) => version));

const placesOf = (places: Places): string => listed(places.map(({ version, places: count }) => [version, count]));

const itemRow = ({ item, change, replaced, preview }: ItemChange) => [item, change, replaced, placesOf(preview)];

/**
 * Whether the versions of an item differ, where the numbers of places are not known on both sides. One side lists the
 * item: the other then has the versions of live, which the change names too.
 */
function versionsDiffer(a: Items, b: Items): boolean {
  const [inA, inB] = [a, b].map(({ changes }) => new Map(changes.map((change) => [change.item, change])));
  const items = new Set([...inA!.keys(), ...inB!.keys()]);
  return [...items].some((item) => {
    const [one, other] = [inA!.get(item), inB!.get(item)];
    const live = (one ?? other)!.live;
    return versionsOf(one?.preview ?? live) !== versionsOf(other?.preview ?? live);
  });
}

function itemsDiffer(a: Items, b: Items): boolean {
  if (isWhole(a) && isWhole(b)) return listed(a.changes.map(itemRow)) !== listed(b.changes.map(itemRow));
  if (a.state === 'binding-unreadable' || b.state === 'binding-unreadable') return false; // nothing is told of one
  if (a.details === 'shown' && b.details === 'shown') return versionsDiffer(a, b);
  return a.state === b.state && a.count !== b.count;
}

function filesDiffer(a: Files, b: Files): boolean {
  if (a.state !== 'compared' || b.state !== 'compared') return false;
  if (a.details !== 'shown' || b.details !== 'shown') return a.count !== b.count;
  const rows = ({ changes }: Files) =>
    listed(changes.map(({ name, companionOf, preview }) => [name, companionOf, preview?.sha256 ?? null]));
  return rows(a) !== rows(b);
}

const pictureFilesDiffer = (a: Difference['pictureFiles'], b: Difference['pictureFiles']): boolean =>
  a !== 'not-known' && b !== 'not-known' && a !== b;

const isKnownToDiffer = (a: Difference, b: Difference): boolean =>
  itemsDiffer(a.items, b.items) || filesDiffer(a.files, b.files) || pictureFilesDiffer(a.pictureFiles, b.pictureFiles);

/** Null: the server is older than such answers. */
async function readOrOlder(core: CoreCaller, about: { site: string; preview: string }): Promise<ReadDiff | null> {
  try {
    return await readDiff(core, about);
  } catch (error) {
    if ((await failureOf(error)).coreError.code !== 'DETAIL_UNSUPPORTED') throw error;
    return null;
  }
}

/** «differ» can also hide a loss: the server warns of it apart. */
const fewerPicturesIn = ({ warnings }: ReadDiff['diff']['detail']): Set<string> =>
  new Set(warnings.flatMap(({ code, page }) => (code === 'PAGE_FEWER_PICTURE_FILES' && page !== null ? [page] : [])));

/** What `preview` has on `pages`. */
export async function previewContent(
  core: CoreCaller,
  about: { site: string; preview: string },
  pages: readonly string[],
): Promise<PreviewContent> {
  const read = await readOrOlder(core, about);
  if (read === null) {
    return { pages: new Map(pages.map((id) => [id, null])), fewerPictures: new Set(), redirects: null };
  }
  const { detail } = read.diff;
  const rows = new Map(detail.pages.map((page) => [page.id, page.difference]));
  const contents = pages.map((id) => [id, rows.has(id) ? rows.get(id)! : AS_LIVE] as const);
  return { pages: new Map(contents), fewerPictures: fewerPicturesIn(detail), redirects: redirectChangesIn(detail) };
}

/** The pages of which the server does not tell everything that is compared. */
export const notTold = ({ pages }: PreviewContent): string[] =>
  [...pages].filter(([, page]) => !isTold(page)).map(([id]) => id);

const knowsPictures = (id: string, { pages }: PreviewContent): boolean =>
  (pages.get(id)?.pictureFiles ?? 'not-known') !== 'not-known';

/** Whether only one of the two has fewer picture files than live. */
const lossDiffers = (id: string, reviewed: PreviewContent, prepared: PreviewContent): boolean =>
  knowsPictures(id, reviewed) &&
  knowsPictures(id, prepared) &&
  reviewed.fewerPictures.has(id) !== prepared.fewerPictures.has(id);

/** The pages that differ, and those that were told whole in `reviewed` and are not in `prepared`. */
export function changedSince(reviewed: PreviewContent, prepared: PreviewContent): string[] {
  const isChanged = (before: Difference | null, now: Difference | null): boolean => {
    if (before === null) return false;
    return now === null || (isTold(before) && !isTold(now)) || isKnownToDiffer(before, now);
  };
  return [...reviewed.pages]
    .filter(([id, page]) => isChanged(page, prepared.pages.get(id) ?? null) || lossDiffers(id, reviewed, prepared))
    .map(([id]) => id);
}

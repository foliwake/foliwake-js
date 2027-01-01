// The pages that show a picture of a batch: as the list has them, and which of those there are now the list does not
// have. Whoever approved the list has not seen the latter.
import type { Catalog, MediaItem } from './add-item.js';
import type { ListedChannel, ListedFile, ListedPage, ListedPages } from './batch-list.js';
import { type PictureUsage, type UsingPage, askUsesOrNot, shownIn, usageOf } from './usage.js';
import type { WorkingNames, WorkingUses } from './working-uses.js';

/** The usage of items by their id and revision, each asked for once: so all that is made of it says the same. */
export type LookedAt = Map<string, Promise<PictureUsage>>;

interface Looking {
  catalog: Catalog;
  workingNames: () => Promise<WorkingNames>;
  /** Without it every question is asked anew. */
  lookedAt?: LookedAt;
}

async function askPages({ catalog, workingNames }: Looking, item: MediaItem): Promise<PictureUsage> {
  const names = await workingNames();
  return usageOf(item.path, item, await askUsesOrNot(catalog, item), names);
}

/** Where the item is used now. */
export function lookAtPages(looking: Looking, item: MediaItem): Promise<PictureUsage> {
  const { lookedAt } = looking;
  const key = `${item.id} ${item.rev}`;
  const usage = lookedAt?.get(key) ?? askPages(looking, item);
  lookedAt?.set(key, usage);
  return usage;
}

const listedPage = (page: UsingPage): ListedPage => ({
  id: page.id,
  path: page.path,
  channels: shownIn(page).map(({ channel, path, shared }) => ({ channel, path, shared })),
});

/** A working file and the page it is: another page in the same file is another place. */
const placeOf = ({ file, id, path }: ListedFile): string => JSON.stringify([file, id, path]);

/** Each file once, however often it names the picture. */
function listedFiles(working: WorkingUses): ListedFile[] {
  const uses = working.state === 'read' ? working.uses : [];
  const files = uses.map(({ file, page: { id, path } }): ListedFile => ({ file, id, path }));
  return [...new Map(files.map((each) => [placeOf(each), each])).values()];
}

function fileText({ file, id, path }: ListedFile): string {
  const page = path ?? id;
  return page === null ? file : `${file} (page ${page})`;
}

const sitePages = ({ site }: PictureUsage): ListedPage[] => (site.state === 'told' ? site.pages.map(listedPage) : []);

export const listedPages = (usage: PictureUsage): ListedPages => ({
  complete: usage.complete,
  site: sitePages(usage),
  working: listedFiles(usage.working),
});

/**
 * Whether the list has the page with every channel that shows the picture, as what it is there: a page that went live
 * since, or became the header of the site, reaches people who did not see the picture there before.
 */
function isListed({ id, channels }: ListedPage, listed: readonly ListedPage[]): boolean {
  const same = listed.find((page) => page.id === id);
  if (same === undefined) return false;
  const has = ({ channel, shared }: ListedChannel): boolean =>
    same.channels.some((each) => each.channel === channel && each.shared === shared);
  return channels.every(has);
}

/** How a message names the pages that are not in the list. */
export function pagesNotListed(listed: ListedPages, usage: PictureUsage): string[] {
  const places = new Set(listed.working.map(placeOf));
  const pages = sitePages(usage).filter((page) => !isListed(page, listed.site));
  const working = listedFiles(usage.working).filter((each) => !places.has(placeOf(each)));
  return [...pages.map(({ path }) => path), ...working.map(fileText)];
}

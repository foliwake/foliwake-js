// The pages that show a picture of a batch: as the list has them, and which of those there are now the list does not
// have. Whoever approved the list has not seen the latter.
import type { Catalog, MediaItem } from './add-picture.js';
import type { ListedChannel, ListedFile, ListedPage, ListedPages } from './batch-list.js';
import { type PictureUsage, type UsingPage, askUsesOrNot, shownIn, usageOf } from './usage.js';
import type { WorkingNames, WorkingUses } from './working-uses.js';

/** Where the item is used now. */
export async function lookAtPages(catalog: Catalog, item: MediaItem, names: WorkingNames): Promise<PictureUsage> {
  return usageOf(item.path, item, await askUsesOrNot(catalog, item), names);
}

const listedPage = (page: UsingPage): ListedPage => ({
  id: page.id,
  path: page.path,
  channels: shownIn(page).map(({ channel, path, shared }) => ({ channel, path, shared })),
});

/** Each file once, however often it names the picture. */
function listedFiles(working: WorkingUses): ListedFile[] {
  const uses = working.state === 'read' ? working.uses : [];
  const byFile = new Map(uses.map(({ file, page: { id, path } }) => [file, { file, id, path }]));
  return [...byFile.values()];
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

/** How a message names the pages that are not in the list; a working file is known by its path alone. */
export function pagesNotListed(listed: ListedPages, usage: PictureUsage): string[] {
  const files = new Set(listed.working.map(({ file }) => file));
  const pages = sitePages(usage).filter((page) => !isListed(page, listed.site));
  const working = listedFiles(usage.working).filter(({ file }) => !files.has(file));
  return [...pages.map(({ path }) => path), ...working.map(({ file }) => file)];
}

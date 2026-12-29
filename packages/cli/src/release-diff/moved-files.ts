// Data files that a page had beside it on live and has from Media in the preview, with the same content: the server
// tells such a file as gone, though its readers get the same bytes. Media tells the SHA-256 of each version by name.
// What Media does not tell stays as the server said it.
import type { CoreCaller } from '../core-types.js';
import { firstRequest } from '../media/ask-versions.js';
import type { ChangedPage, Detail, Warning } from './read-diff.js';

type Difference = NonNullable<ChangedPage['difference']>;
type FileChange = Difference['files']['changes'][number];
type ItemChange = Difference['items']['changes'][number];

/** `file`: its name on live; `path`: the name in Media of the item that has the same content. */
export interface MovedFile {
  page: string;
  file: string;
  item: string;
  path: string;
  version: number;
}

const isGone = (file: FileChange): file is FileChange & { live: NonNullable<FileChange['live']> } =>
  file.change === 'removed' && file.live !== null;

const isAdded = (item: ItemChange): item is ItemChange & { now: NonNullable<ItemChange['now']> } =>
  item.change === 'added' && item.now !== null;

/** What may be a move on a page: files that are gone, and items that are new there. */
function candidatesOf({ difference }: ChangedPage) {
  const gone = difference?.files.changes.filter(isGone) ?? [];
  const added = difference?.items.changes.filter(isAdded) ?? [];
  return gone.length === 0 || added.length === 0 ? null : { gone, added };
}

/** The SHA-256 of each version told, by `<item>@<version>`. */
async function contentsOf(core: CoreCaller, site: string, names: readonly string[]): Promise<Map<string, string>> {
  const contents = new Map<string, string>();
  for (let left = names; left.length > 0;) {
    const some = firstRequest(left);
    left = left.slice(some.length);
    const answer = await core.media.resolve({ site, names: some, versions: true });
    for (const { item } of answer.names) {
      for (const { n, sha256 } of item?.versions ?? []) contents.set(`${item!.id}@${n}`, sha256);
    }
  }
  return contents;
}

function movedOn(page: ChangedPage, contents: ReadonlyMap<string, string>): MovedFile[] {
  const { gone = [], added = [] } = candidatesOf(page) ?? {};
  return gone.flatMap(({ name, live }) => {
    const places = added.flatMap(({ item, now, preview }) =>
      preview.map(({ version }) => ({ page: page.id, file: name, item, path: now.path, version })),
    );
    const same = places.find(({ item, version }) => contents.get(`${item}@${version}`) === live.sha256);
    return same ? [same] : [];
  });
}

/** The files that only moved into Media. None when Media cannot be asked: the comparison stands without it. */
export async function movedFiles(core: CoreCaller, site: string, pages: readonly ChangedPage[]): Promise<MovedFile[]> {
  const names = pages.flatMap((page) => candidatesOf(page)?.added.map(({ now }) => now.path) ?? []);
  if (names.length === 0) return [];
  const contents = await contentsOf(core, site, [...new Set(names)]).catch(() => null);
  return contents === null ? [] : pages.flatMap((page) => movedOn(page, contents));
}

const isLoss = ({ change }: { change: string }): boolean => change === 'removed' || change === 'fewer';

/** Whether all that the page lost of files is known, and moved. */
function hasOnlyMoved({ id, difference }: ChangedPage, moved: readonly MovedFile[]): boolean {
  if (difference === null) return false;
  const { items, files } = difference;
  const isKnown = [items, files].every(({ state, details }) => state === 'compared' && details === 'shown');
  const own = new Set(moved.filter(({ page }) => page === id).map(({ file }) => file));
  const lostItems = items.changes.filter((item) => isLoss(item) && item.kind !== 'image');
  return isKnown && lostItems.length === 0 && files.changes.filter(isLoss).every(({ name }) => own.has(name));
}

/** The warnings without those about lost files on pages whose files only moved. */
export function withoutMoved({ warnings, pages }: Detail, moved: readonly MovedFile[]): Warning[] {
  const settled = new Set(pages.filter((page) => hasOnlyMoved(page, moved)).map(({ id }) => id));
  return warnings.filter(({ code, page }) => code !== 'PAGE_LOST_FILES' || page === null || !settled.has(page));
}

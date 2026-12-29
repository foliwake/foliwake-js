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

/** A place of a page that shows an item of Media only in the preview; each stands for one file at most. */
interface NewPlace {
  item: string;
  path: string;
  version: number;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** A file prepared for another one is left out: it is known by both names, and goes with the other. */
const isGone = (file: FileChange): file is FileChange & { live: NonNullable<FileChange['live']> } =>
  file.change === 'removed' && file.companionOf === null && SHA256.test(file.live?.sha256 ?? '');

/** Pictures are left out: Media keeps their originals to itself and sends pictures made of them. */
const isAdded = (item: ItemChange): item is ItemChange & { now: NonNullable<ItemChange['now']> } =>
  item.change === 'added' && item.kind !== 'image' && item.now !== null;

const isWhole = ({ state, details, count, changes }: Difference['items'] | Difference['files']): boolean =>
  state === 'compared' && details === 'shown' && count === changes.length;

const placesOf = ({ item, now, preview }: ItemChange & { now: NonNullable<ItemChange['now']> }): NewPlace[] =>
  preview.flatMap(({ version, places }) => Array(places ?? 1).fill({ item, path: now.path, version }));

/** What may be a move on a page whose lists are whole: files that are gone, and places that are new there. */
function candidatesOf({ difference }: ChangedPage) {
  if (difference === null || !isWhole(difference.items) || !isWhole(difference.files)) return null;
  const gone = difference.files.changes.filter(isGone);
  const places = difference.items.changes.filter(isAdded).flatMap(placesOf);
  return gone.length === 0 || places.length === 0 ? null : { gone, places };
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
  const { gone = [], places = [] } = candidatesOf(page) ?? {};
  const free = [...places];
  return gone.flatMap(({ name, live }) => {
    const at = free.findIndex(({ item, version }) => contents.get(`${item}@${version}`) === live.sha256);
    if (at === -1) return [];
    const [place] = free.splice(at, 1);
    return [{ page: page.id, file: name, ...place! }];
  });
}

/** The files that only moved into Media. None when Media cannot be asked: the comparison stands without it. */
export async function movedFiles(core: CoreCaller, site: string, pages: readonly ChangedPage[]): Promise<MovedFile[]> {
  const names = pages.flatMap((page) => candidatesOf(page)?.places.map(({ path }) => path) ?? []);
  if (names.length === 0) return [];
  const contents = await contentsOf(core, site, [...new Set(names)]).catch(() => null);
  return contents === null ? [] : pages.flatMap((page) => movedOn(page, contents));
}

const isLoss = ({ change }: { change: string }): boolean => change === 'removed' || change === 'fewer';

/** Whether all that the page lost of files is known, and moved: at least one did, and nothing else is lost. */
function hasOnlyMoved({ id, difference }: ChangedPage, moved: readonly MovedFile[]): boolean {
  const own = new Set(moved.filter(({ page }) => page === id).map(({ file }) => file));
  if (difference === null || own.size === 0) return false;
  const lostItems = difference.items.changes.filter((item) => isLoss(item) && item.kind !== 'image');
  const lostFiles = difference.files.changes.filter(isLoss);
  return lostItems.length === 0 && lostFiles.every(({ name, companionOf }) => companionOf === null && own.has(name));
}

/** The warnings without those about lost files on pages whose files only moved. */
export function withoutMoved({ warnings, pages }: Detail, moved: readonly MovedFile[]): Warning[] {
  const settled = new Set(pages.filter((page) => hasOnlyMoved(page, moved)).map(({ id }) => id));
  return warnings.filter(({ code, page }) => code !== 'PAGE_LOST_FILES' || page === null || !settled.has(page));
}

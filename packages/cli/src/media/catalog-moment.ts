// The media catalog as it was at one moment, though it takes many requests to read it. Every change of an item gives it
// another revision: when a list asked for after all items were read has them all, each at the revision that was read,
// then all of it was so together when that list was begun.
import type { Catalog, MediaItem } from './add-picture.js';
import { type ItemRow, allItems } from './all-items.js';
import { ExportError } from './export-list.js';
import { codeOf, readPatiently } from './requests.js';
import { eachOf } from './several.js';

/** How often the catalog is looked at before it is called too busy. */
const LOOKS = 6;
const READS_AT_ONCE = 4;

export interface Moment {
  /** By name. */
  items: MediaItem[];
  /** When the catalog was so. */
  takenAt: string;
}

const rowsOf = (catalog: Catalog, under: string | null) =>
  allItems(catalog, under === null ? {} : { folder: under }, readPatiently);

/** The item now; null when it is gone. */
async function itemNow({ core, site }: Catalog, id: string): Promise<MediaItem | null> {
  try {
    return await readPatiently(() => core.media.get({ site, item: `~${id}` }));
  } catch (error) {
    if (codeOf(error) === 'MEDIA_ITEM_UNKNOWN') return null;
    throw error;
  }
}

/** The rows that `known` does not have at the same revision. */
const newRows = (rows: readonly ItemRow[], known: ReadonlyMap<string, MediaItem>): ItemRow[] =>
  rows.filter(({ id, rev }) => known.get(id)?.rev !== rev);

function goneIds(rows: readonly ItemRow[], known: ReadonlyMap<string, MediaItem>): string[] {
  const there = new Set(rows.map(({ id }) => id));
  return [...known.keys()].filter((id) => !there.has(id));
}

const byName = (a: MediaItem, b: MediaItem): number => (a.path < b.path ? -1 : 1);

/** Every item, or those below the folder `under`, at one moment. */
export async function catalogMoment(catalog: Catalog, under: string | null): Promise<Moment> {
  const known = new Map<string, MediaItem>();
  for (let look = 1; look <= LOOKS; look += 1) {
    const takenAt = new Date().toISOString();
    const { items: rows, isWhole } = await rowsOf(catalog, under);
    for (const id of goneIds(rows, known)) known.delete(id);
    const changed = newRows(rows, known);
    if (isWhole && changed.length === 0) return { items: [...known.values()].sort(byName), takenAt };
    await eachOf(changed, READS_AT_ONCE, async ({ id }) => {
      const item = await itemNow(catalog, id);
      if (item !== null) known.set(id, item);
    });
  }
  throw new ExportError('The catalog changes all the time. Run the command again when nobody works on the pictures.');
}

/** How many items are new, changed or gone since `moment`. */
export async function changedSince(catalog: Catalog, under: string | null, { items }: Moment): Promise<number> {
  const known = new Map(items.map((item) => [item.id, item]));
  const { items: rows } = await rowsOf(catalog, under);
  return newRows(rows, known).length + goneIds(rows, known).length;
}

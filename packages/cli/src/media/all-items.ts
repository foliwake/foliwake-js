// Every page of `media.list`.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import type { Catalog } from './add-picture.js';
import { codeOf, readOnce } from './requests.js';

const PAGE = 200;

export type ItemRow = CoreOutput<'media.list'>['items'][number];

export interface ItemRows {
  items: ItemRow[];
  /** Whether each item was seen once and none was missed, which a rename between two pages can cause. */
  isWhole: boolean;
}

export type Filters = Omit<CoreInput<'media.list'>, 'site' | 'cursor' | 'limit'>;

const isWholeList = (items: readonly ItemRow[], total: number): boolean =>
  items.length === total && new Set(items.map(({ id }) => id)).size === total;

/**
 * Every page of the list, each asked for by `read`. A cursor the server does not take, as after its update, starts the
 * list again, once.
 */
export async function allItems({ core, site }: Catalog, filters: Filters, read = readOnce): Promise<ItemRows> {
  let mayRestart = true;
  let items: ItemRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    try {
      const page = await read(() => core.media.list({ ...filters, site, limit: PAGE, cursor }));
      items.push(...page.items);
      if (page.cursor === null) return { items, isWhole: isWholeList(items, page.total) };
      cursor = page.cursor;
    } catch (error) {
      if (cursor === undefined || !mayRestart || codeOf(error) !== 'CURSOR_INVALID') throw error;
      mayRestart = false;
      items = [];
      cursor = undefined;
    }
  }
}

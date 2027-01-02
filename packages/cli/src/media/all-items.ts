// Every page of `media.list`.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import { CoreFailure } from '../remote/core-failure.js';
import type { Catalog } from './add-item.js';
import { nounsOf } from './item-kinds.js';
import { tooOldFor } from './refused-format.js';
import { codeOf, readOnce } from './requests.js';

const PAGE = 200;

export type ItemRow = CoreOutput<'media.list'>['items'][number];

export interface ItemRows {
  items: ItemRow[];
  /**
   * Whether each item was seen once and none was missed, which a change between two pages can cause. Every page has to
   * tell the total of the first one: an item that came and went meanwhile leaves a list that never was.
   */
  isWhole: boolean;
}

export type Filters = Omit<CoreInput<'media.list'>, 'site' | 'cursor' | 'limit'>;

function isWholeList(items: readonly ItemRow[], totals: readonly number[]): boolean {
  const [total] = totals;
  const isSteady = totals.every((each) => each === total);
  return isSteady && items.length === total && new Set(items.map(({ id }) => id)).size === total;
}

/**
 * Every page of the list, each asked for by `read`. A cursor the server does not take, as after its update, starts the
 * list again, once.
 */
export async function allItems({ core, site }: Catalog, filters: Filters, read = readOnce): Promise<ItemRows> {
  let mayRestart = true;
  let items: ItemRow[] = [];
  let totals: number[] = [];
  let cursor: string | undefined;
  for (;;) {
    try {
      const page = await read(() => core.media.list({ ...filters, site, limit: PAGE, cursor }));
      items.push(...page.items);
      totals.push(page.total);
      if (page.cursor === null) return { items, isWhole: isWholeList(items, totals) };
      cursor = page.cursor;
    } catch (error) {
      if (cursor === undefined || !mayRestart || codeOf(error) !== 'CURSOR_INVALID') throw error;
      mayRestart = false;
      items = [];
      totals = [];
      cursor = undefined;
    }
  }
}

/** Whether the server refused the question for the kind it names. */
export function isAboutKind(error: unknown): boolean {
  if (!(error instanceof CoreFailure) || error.coreError.code !== 'INVALID_INPUT') return false;
  return error.coreError.fields?.some(({ path }) => path === 'kind') ?? false;
}

/** The same of items of one kind, which an older server may not know. */
export async function itemsOfKind(catalog: Catalog, filters: Filters): Promise<ItemRows> {
  try {
    return await allItems(catalog, filters);
  } catch (error) {
    if (filters.kind === undefined || !isAboutKind(error)) throw error;
    throw new Error(tooOldFor(catalog.files.origin, nounsOf(filters.kind)));
  }
}

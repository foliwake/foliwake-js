// Which pages show a picture of the media catalog: those of the live site and the preview, as the server tells them,
// and the working files here (working-uses.ts), as one answer that counts each page once and says what it does not
// know.
import type { CoreOutput } from '@foliwake/core-contract';

import type { Catalog, MediaItem } from './add-item.js';
import { codeOf, readPatiently } from './requests.js';
import { type WorkingNames, type WorkingUse, type WorkingUses, workingUses } from './working-uses.js';

type ItemUses = CoreOutput<'media.uses'>;
export type UsingPage = ItemUses['pages'][number];

export type SiteUses =
  | ({ state: 'told' } & Pick<ItemUses, 'live' | 'preview' | 'total' | 'pages'>)
  /** The catalog has no item of this name. */
  | { state: 'unknown-name' }
  | { state: 'untold'; problem: string; code?: string };

export type UsedItem = Pick<MediaItem, 'id' | 'path' | 'kind' | 'aliases' | 'current' | 'state'>;

export interface PictureUsage {
  /** The name asked for. */
  name: string;
  /** Null: the server does not know the name, or did not say. */
  item: UsedItem | null;
  /** The pages that show it or name it, each counted once. */
  pages: number;
  /** False: something was not looked at, so there may be more pages. */
  complete: boolean;
  site: SiteUses;
  working: WorkingUses;
}

/** The server cannot say where a picture stands: it is older than the question. */
class UsesUnknown extends Error {}

/** The pages of the site that show the item. */
export async function askUses({ core, site, files }: Catalog, { id }: UsedItem): Promise<SiteUses> {
  try {
    const answer = await readPatiently(() => core.media.uses({ site, item: `~${id}` }));
    const { live, preview, total, pages } = answer;
    return { state: 'told', live, preview, total, pages };
  } catch (error) {
    if (codeOf(error) !== 'PROCEDURE_UNKNOWN') throw error;
    const why = 'cannot say which pages show a picture: its Foliwake engine is older than this command';
    throw new UsesUnknown(`${files.origin} ${why}. Update the server.`);
  }
}

/** The same, with an older server as an answer that tells nothing; any other failure is thrown. */
export async function askUsesOrNot(catalog: Catalog, item: UsedItem): Promise<SiteUses> {
  try {
    return await askUses(catalog, item);
  } catch (error) {
    if (!(error instanceof UsesUnknown)) throw error;
    return { state: 'untold', problem: error.message };
  }
}

/** Every name a page can use for the item. */
const namesOf = ({ path, aliases, id }: UsedItem): string[] => [path, ...aliases, `~${id}`];

/** Whether a page of the site is the page of a working file: the same ID, or the same path in a channel. */
function isPageOf({ page }: WorkingUse, { id, path, live, preview }: UsingPage): boolean {
  if (page.id !== null && page.id === id) return true;
  return page.path !== null && [path, live?.path, preview?.path].includes(page.path);
}

/** A channel that shows the picture, and what the page is there. */
export interface ShownIn {
  channel: 'live' | 'preview';
  path: string;
  shared: UsingPage['shared'];
  versions: number[];
}

/** Each channel that shows the picture, by itself. A server older than this tells the slot of the page alone. */
export function shownIn({ shared, live, preview }: UsingPage): ShownIn[] {
  const of = (channel: ShownIn['channel'], used: UsingPage['live']): ShownIn[] => {
    if (used === null) return [];
    const slot = used.shared === undefined ? shared : used.shared;
    return [{ channel, path: used.path, shared: slot, versions: used.versions }];
  };
  return [...of('live', live), ...of('preview', preview)];
}

const listedPages = (site: SiteUses): readonly UsingPage[] => (site.state === 'told' ? site.pages : []);

/** The working uses on pages that the server did not name. */
export const newUses = ({ site, working }: Pick<PictureUsage, 'site' | 'working'>): WorkingUse[] =>
  working.state === 'read' ? working.uses.filter((use) => !listedPages(site).some((page) => isPageOf(use, page))) : [];

/** Whether the server named all pages it counted: it names at most 200. */
const isListedWhole = (site: SiteUses): boolean => site.state === 'told' && site.pages.length === site.total;

function isReadWhole(working: WorkingUses): boolean {
  if (working.state === 'unread' || working.unproven !== null) return false;
  return working.unread.length === 0 && working.elsewhere.length === 0;
}

function countOf(site: SiteUses, working: WorkingUses): number {
  const total = site.state === 'told' ? site.total : 0;
  // A page here may be one of those the server only counted: then it is not counted again.
  if (site.state === 'told' && !isListedWhole(site)) return total;
  return total + new Set(newUses({ site, working }).map(({ file }) => file)).size;
}

/** The one answer about `name`; `item`: what the server says it is. */
export function usageOf(name: string, item: UsedItem | null, site: SiteUses, names: WorkingNames): PictureUsage {
  const working = workingUses(names, item === null ? [name] : namesOf(item));
  const isSiteWhole = site.state === 'unknown-name' || isListedWhole(site);
  const told = item && {
    id: item.id,
    path: item.path,
    kind: item.kind,
    aliases: item.aliases,
    current: item.current,
    state: item.state,
  };
  const complete = isSiteWhole && isReadWhole(working);
  return { name, item: told, pages: countOf(site, working), complete, site, working };
}

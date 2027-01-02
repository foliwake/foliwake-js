// The items of the media catalog that no checked page names: the server tells those that no page of the live site and
// the preview shows, and what the working files here name is taken away from them. It is never said that an item may
// go: a page nobody looked at may show it. So the answer says what was checked, and what was not.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import type { NamedPictures } from '../local-runtime.js';
import type { Catalog } from './add-item.js';
import { isAboutKind } from './all-items.js';
import { firstRequest } from './ask-versions.js';
import { nounsOf } from './item-kinds.js';
import { isItemId, isItemPath } from './names.js';
import { tooOldFor } from './refused-format.js';
import { codeOf, readPatiently } from './requests.js';
import type { Unlooked, Unproven, WorkingNames } from './working-uses.js';

type ServerAnswer = CoreOutput<'media.unused'>;
export type Filters = Omit<CoreInput<'media.unused'>, 'site'>;
export type CheckedRelease = ServerAnswer['live'];

export type Candidate = ServerAnswer['items'][number] & {
  /** Its current version is of the last seven days, so the page it is for may not be previewed yet. */
  isNew: boolean;
};

export type CheckedFiles =
  | {
      state: 'read';
      pages: number;
      /** Names in them that lead to no item: what they were meant to name may be among the candidates. */
      unknownNames: string[];
      unread: NamedPictures['unread'];
      elsewhere: NamedPictures['elsewhere'];
      /** Why they are not proven to be of the site; null: they are. */
      unproven: Unproven | null;
    }
  | Unlooked;

/** What is never looked at, as `--json` names it. */
const NEVER_CHECKED = [
  'data-fields',
  'collection-and-model-files',
  'narration-files',
  'site-code',
  'branch-previews',
  'sources-never-previewed',
  'drafts-of-others',
  'former-releases',
] as const;

export type NotChecked = (typeof NEVER_CHECKED)[number] | 'live' | 'preview' | 'working-files';

export interface UnreferencedReport {
  site: string;
  server: string;
  /**
   * False: a release or the working files of the site were not read whole, there is no page, or there are too many
   * items.
   */
  complete: boolean;
  /** How many items no page of the live site and the preview shows; null: not known. */
  total: number | null;
  /** How many of those the server named are left out, since the working files here name them. */
  namedHere: number;
  /** The size of the current versions of the candidates; no space that would be freed. */
  bytes: number;
  /** The largest first. */
  candidates: Candidate[];
  checked: { live: CheckedRelease; preview: CheckedRelease; working: CheckedFiles };
  notChecked: NotChecked[];
  safeToDelete: false;
}

/** The items that no page of the live site and the preview shows, as the server tells them. */
export async function askUnused({ core, site, files }: Catalog, filters: Filters): Promise<ServerAnswer> {
  const { origin } = files;
  try {
    return await readPatiently(() => core.media.unused({ ...filters, site }));
  } catch (error) {
    if (filters.kind !== undefined && isAboutKind(error)) throw new Error(tooOldFor(origin, nounsOf(filters.kind)));
    if (codeOf(error) !== 'PROCEDURE_UNKNOWN') throw error;
    const why = 'cannot say which items no page shows: its Foliwake engine is older than this command';
    throw new Error(`${origin} ${why}. Update the server.`);
  }
}

/** Whether an item can have the name; the server refuses a whole question for one that none can. */
const canName = (name: string): boolean => (name.startsWith('~') ? isItemId(name.slice(1)) : isItemPath(name));

/** The id of the item that each name means now, null for none, in as few requests as the server takes. */
async function idsOf({ core, site }: Catalog, all: readonly string[]): Promise<Map<string, string | null>> {
  const ids = new Map<string, string | null>();
  while (ids.size < all.length) {
    const names = firstRequest(all.slice(ids.size));
    const answer = await readPatiently(() => core.media.resolve({ site, names }));
    const told = new Map(answer.names.map(({ name, item }) => [name, item === null ? null : item.id]));
    for (const name of names) {
      const id = told.get(name);
      if (id === undefined) throw new Error('The server did not answer for every name.');
      ids.set(name, id);
    }
  }
  return ids;
}

/** The items the working files name, and the names that lead to none. */
interface NamedItems {
  ids: ReadonlySet<string>;
  unknownNames: string[];
}

const CHANGED =
  'The media catalog said two different things of one name: it changed meanwhile, or the server is wrong. ' +
  'Run the command again.';

/** Refuses to go on when a name of an item in the list means another item, or none, a moment later. */
function requireSame(items: ServerAnswer['items'], told: ReadonlyMap<string, string | null>): void {
  const isOther = (name: string, id: string) => told.has(name) && told.get(name) !== id;
  if (items.some(({ id, path }) => isOther(path, id) || isOther(`~${id}`, id))) throw new Error(CHANGED);
}

/** `items`: those the server listed just before. */
async function namedItems(catalog: Catalog, items: ServerAnswer['items'], working: WorkingNames): Promise<NamedItems> {
  const named = working.state === 'read' ? working.found.named : [];
  const names = [...new Set(named.map(({ name }) => name.trim()))];
  const told = await idsOf(catalog, names.filter(canName));
  requireSame(items, told);
  const ids = [...told.values()].filter((id) => id !== null);
  return { ids: new Set(ids), unknownNames: names.filter((name) => (told.get(name) ?? null) === null) };
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const NEW_DAYS = 7;

const isNew = (at: string, now: number): boolean => now - Date.parse(at) < NEW_DAYS * DAY_MS;

function bySize(a: Candidate, b: Candidate): number {
  return b.current.bytes - a.current.bytes || (a.path < b.path ? -1 : 1);
}

function checkedFiles(working: WorkingNames, unknownNames: string[]): CheckedFiles {
  if (working.state === 'unread') return working;
  const { pages, unread, elsewhere } = working.found;
  return { state: 'read', pages, unknownNames, unread, elsewhere, unproven: working.unproven };
}

/** Whether all working files of the site were read, as far as they are here. */
export const isReadWhole = (working: CheckedFiles): boolean =>
  working.state === 'read' && working.unread.length === 0 && working.unproven === null;

/** Whether the site has any page to look at. */
export const hasPages = ({ live, preview }: Pick<ServerAnswer, 'live' | 'preview'>): boolean =>
  (live.pages ?? 0) + (preview.pages ?? 0) > 0;

/** How many items the server named; the working files here name some of them. */
export const toldItems = ({ candidates, namedHere }: Pick<UnreferencedReport, 'candidates' | 'namedHere'>): number =>
  candidates.length + namedHere;

/** Whether there are more items than the server named. */
export const isCut = (report: UnreferencedReport): boolean => report.total !== null && report.total > toldItems(report);

export const isUnread = ({ state }: CheckedRelease): boolean => state === 'unread';

function notCheckedOf({ live, preview, working }: UnreferencedReport['checked']): NotChecked[] {
  const releases = { live, preview };
  const channels = (['live', 'preview'] as const).filter((channel) => isUnread(releases[channel]));
  return [...channels, ...(isReadWhole(working) ? [] : (['working-files'] as const)), ...NEVER_CHECKED];
}

/**
 * The one answer. Without a page of the site, or with a release that cannot be read, every item would look as if
 * nothing named it: then there are no candidates.
 */
export async function unreferenced(
  catalog: Catalog,
  answer: ServerAnswer,
  working: WorkingNames,
  now = Date.now(),
): Promise<UnreferencedReport> {
  const { live, preview } = answer;
  const isKnown = !isUnread(live) && !isUnread(preview) && answer.total !== null && hasPages(answer);
  const items = isKnown ? answer.items : [];
  const named = await namedItems(catalog, items, working);
  const left = items.filter(({ id }) => !named.ids.has(id));
  const candidates = left.map((item) => ({ ...item, isNew: isNew(item.current.at, now) })).sort(bySize);
  const checked = { live, preview, working: checkedFiles(working, named.unknownNames) };
  return {
    ...{ site: catalog.site, server: catalog.files.origin },
    complete: isKnown && answer.complete && isReadWhole(checked.working),
    total: isKnown ? answer.total : null,
    namedHere: items.length - left.length,
    bytes: candidates.reduce((sum, { current }) => sum + current.bytes, 0),
    candidates,
    checked,
    notChecked: notCheckedOf(checked),
    safeToDelete: false,
  };
}

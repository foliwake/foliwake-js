// What the page of `foliwake asset review` shows of each draft: what it would do, the version it would replace, and the
// pages that use it. All of it is what `asset send` found (media/batch-prepare.ts); nothing is judged here again.
import { createHash } from 'node:crypto';

import type { CheckedEntry } from '../media/batch-check.js';
import { type BatchEntry, isReplacing } from '../media/batch-list.js';
import type { PreparedBatch } from '../media/batch-prepare.js';
import { type JudgedDraft, isInCatalog, isToSend } from '../media/draft-states.js';
import type { SiteItem, SiteNames } from '../media/site-names.js';
import { isShared } from '../media/replace-guard.js';
import { type PictureUsage, newUses, shownIn } from '../media/usage.js';
import { notReadLines } from '../render/usage.js';

/** What is shown and compared. The page has a viewer for each kind; `asset send` takes pictures only. */
export type CardKind = 'picture';

/** The version that the site shows now. */
export interface CurrentFile {
  item: string;
  version: number;
  sha256: string;
  bytes: number;
  ext: string;
  title: string;
  alt: SiteItem['alt'];
  tags: readonly string[];
}

/** A place where the item is used; `links`: where a person can look at it. */
interface UsedPlace {
  where: string;
  title: string | null;
  shared: 'header' | 'footer' | null;
  links: { channel: 'live' | 'preview'; url: string }[];
}

export interface CardPages {
  count: number;
  /** Whether a replacement changes more than one page: there are several, or it is in a header or footer. */
  isShared: boolean;
  /** False: there may be more. */
  isComplete: boolean;
  places: UsedPlace[];
  /** What was not looked at. */
  notRead: string[];
}

export interface Card {
  kind: CardKind;
  name: string;
  file: string;
  state: 'new' | 'replace' | 'refused';
  /** Why it cannot be chosen. */
  why: string | null;
  /**
   * What a decision is bound to: another text when the entry of the list or the pages that are shown are others. Null:
   * there is nothing to see.
   */
  seal: string | null;
  entry: BatchEntry | null;
  current: CurrentFile | null;
  pages: CardPages | null;
  /** Other new drafts with the same bytes: only one of them can be sent. */
  twins: string[];
}

const isWebAddress = (url: string | null): url is string => url !== null && /^https?:\/\//i.test(url);

function placesOf(usage: PictureUsage): UsedPlace[] {
  const pages = usage.site.state === 'told' ? usage.site.pages : [];
  const onSite = pages.map((page): UsedPlace => {
    const channels = [
      { channel: 'live' as const, url: page.live?.link ?? null },
      { channel: 'preview' as const, url: page.preview?.link ?? null },
    ];
    const links = channels.flatMap(({ channel, url }) => (isWebAddress(url) ? [{ channel, url }] : []));
    const shared = shownIn(page).find((each) => each.shared !== null)?.shared ?? null;
    return { where: page.path, title: page.title, shared, links };
  });
  const files = new Map(newUses(usage).map(({ file, page }) => [file, page.path ?? page.id]));
  const working = [...files].map(([where, title]): UsedPlace => ({ where, title, shared: null, links: [] }));
  return [...onSite, ...working];
}

function pagesOf({ entry, usage }: CheckedEntry): CardPages | null {
  if (usage === undefined || !isReplacing(entry)) return null;
  const site = usage.site.state === 'untold' ? [usage.site.problem] : [];
  const { pages: count, complete: isComplete } = usage;
  const notRead = [...site, ...notReadLines(usage.working)];
  return { count, isShared: isShared(usage), isComplete, places: placesOf(usage), notRead };
}

/** The current version as the list means it; null when the catalog has another one by now. */
function currentOf(entry: BatchEntry, item: SiteItem | undefined): CurrentFile | null {
  if (!isReplacing(entry) || item === undefined) return null;
  const { item: id, rev, version } = entry.replaces;
  if (item.id !== id || item.rev !== rev || item.current.n !== version) return null;
  const { sha256, bytes, ext } = item.current;
  return { item: id, version, sha256, bytes, ext, title: item.title, alt: item.alt, tags: item.tags };
}

/** `session`: a decision of an earlier review is none of this one. */
const sealOf = (session: string, entry: BatchEntry, pages: CardPages | null): string =>
  createHash('sha256')
    .update(JSON.stringify([session, entry, pages]))
    .digest('hex');

const CHANGED_NOW = 'somebody changed it in the catalog just now: look again';

function whyNot({ entry, state, why }: CheckedEntry, current: CurrentFile | null): string | null {
  if (state === 'refused') return why ?? 'it cannot be sent';
  if (state === 'there') return 'the site shows it already';
  return isReplacing(entry) && current === null ? CHANGED_NOW : null;
}

function listedCard(session: string, checked: CheckedEntry, site: SiteNames): Card {
  const { entry, draft } = checked;
  const current = currentOf(entry, site.get(entry.name));
  const why = whyNot(checked, current);
  const pages = pagesOf(checked);
  return {
    kind: 'picture',
    name: entry.name,
    file: draft?.file ?? entry.name,
    state: why !== null ? 'refused' : isReplacing(entry) ? 'replace' : 'new',
    why,
    seal: sealOf(session, entry, pages),
    entry,
    current,
    pages,
    twins: [],
  };
}

/** A draft that is in no list, since it is invalid or nobody can say what it is. */
const unlistedCard = ({ name, file, says }: JudgedDraft): Card => ({
  kind: 'picture',
  name: name ?? file,
  file,
  state: 'refused',
  why: says,
  seal: null,
  entry: null,
  current: null,
  pages: null,
  twins: [],
});

/** Names the new drafts that have the same bytes: `asset send` refuses a list with two of them. */
export function findTwins(cards: readonly Card[]): void {
  const sendable = cards.filter(({ state }) => state !== 'refused');
  const twinsOf = ({ name, state, entry }: Card): string[] => {
    if (state !== 'new') return [];
    const same = sendable.filter((other) => other.name !== name && other.entry!.sha256 === entry!.sha256);
    return same.map((other) => other.name);
  };
  for (const card of cards) card.twins = twinsOf(card);
}

export interface CardSet {
  cards: Card[];
  /** Drafts that the catalog has already. */
  unchanged: number;
}

/** The cards of the drafts that `names` mean, in the order that a list has them; without names of every draft. */
export function cardsOf(
  session: string,
  { drafts, checked }: PreparedBatch,
  site: SiteNames,
  names: readonly string[],
): CardSet {
  const meant = drafts.filter(({ name }) => names.length === 0 || names.includes(name ?? ''));
  const listed = checked.map((each) => listedCard(session, each, site));
  const others = meant.filter((draft) => !isToSend(draft) && !isInCatalog(draft)).map(unlistedCard);
  const order = new Map(drafts.map(({ file }, at) => [file, at]));
  const placeOf = ({ file }: Card): number => order.get(file) ?? order.size;
  const cards = [...listed, ...others].sort((a, b) => placeOf(a) - placeOf(b));
  findTwins(cards);
  return { cards, unchanged: meant.filter(isInCatalog).length };
}

// What the page of `foliwake asset review` shows of each draft: what it would do, the version it would replace, and the
// pages that use it. All of it is what `asset send` found (media/batch-prepare.ts); nothing is judged here again.
import { createHash } from 'node:crypto';

import type { CheckedEntry } from '../media/batch-check.js';
import { type BatchEntry, isReplacing } from '../media/batch-list.js';
import type { PreparedBatch } from '../media/batch-prepare.js';
import { type JudgedDraft, isInCatalog, isToSend } from '../media/draft-states.js';
import type { SiteItem, SiteNames } from '../media/site-names.js';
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
  /** What a decision is bound to: another text when anything of the entry is another. Null: there is nothing to see. */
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
  const isComplete = usage.complete && entry.pages.complete;
  const notRead = [...site, ...notReadLines(usage.working)];
  return { count: usage.pages, isComplete, places: placesOf(usage), notRead };
}

/** The current version as the list means it; null when the catalog has another one by now. */
function currentOf(entry: BatchEntry, item: SiteItem | undefined): CurrentFile | null {
  if (!isReplacing(entry) || item === undefined) return null;
  const { item: id, rev, version } = entry.replaces;
  if (item.id !== id || item.rev !== rev || item.current.n !== version) return null;
  const { sha256, bytes } = item.current;
  return { item: id, version, sha256, bytes, title: item.title, alt: item.alt, tags: item.tags };
}

/** `session`: a decision of an earlier review is none of this one. */
const sealOf = (session: string, entry: BatchEntry): string =>
  createHash('sha256')
    .update(JSON.stringify([session, entry]))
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
  return {
    kind: 'picture',
    name: entry.name,
    file: draft?.file ?? entry.name,
    state: why !== null ? 'refused' : isReplacing(entry) ? 'replace' : 'new',
    why,
    seal: sealOf(session, entry),
    entry,
    current,
    pages: pagesOf(checked),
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
function findTwins(cards: readonly Card[]): void {
  const fresh = cards.filter(({ state }) => state === 'new');
  for (const card of fresh) {
    const same = cards.filter(({ entry }) => entry !== null && entry.sha256 === card.entry!.sha256);
    card.twins = same.filter(({ name, state }) => name !== card.name && state !== 'refused').map(({ name }) => name);
  }
}

export interface CardSet {
  cards: Card[];
  /** Drafts that the catalog has already. */
  unchanged: number;
}

/** The cards of the drafts that `names` mean, sorted by name; without names of every draft. */
export function cardsOf(
  session: string,
  { drafts, checked }: PreparedBatch,
  site: SiteNames,
  names: readonly string[],
): CardSet {
  const meant = drafts.filter(({ name }) => names.length === 0 || names.includes(name ?? ''));
  const listed = checked.map((each) => listedCard(session, each, site));
  const others = meant.filter((draft) => !isToSend(draft) && !isInCatalog(draft)).map(unlistedCard);
  const cards = [...listed, ...others].sort((a, b) => (a.name < b.name ? -1 : 1));
  findTwins(cards);
  return { cards, unchanged: meant.filter(isInCatalog).length };
}

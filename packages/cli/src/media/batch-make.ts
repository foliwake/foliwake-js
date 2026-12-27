// The list of `foliwake asset send --save`: the drafts that the catalog does not have, each with what it would replace
// and where that is used now.
import { type Catalog, type MediaItem, findItem } from './add-picture.js';
import type { BatchContext } from './batch-check.js';
import { BATCH_SCHEMA, BatchError, type BatchEntry, type BatchList } from './batch-list.js';
import { listedPages, lookAtPages } from './batch-pages.js';
import { type JudgedDraft, type PictureBytes, isToSend } from './draft-states.js';
import { readPatiently } from './requests.js';
import { eachOf } from './several.js';

const AT_ONCE = 4;

/** A draft for the list, and what was read of it. */
interface ChosenDraft {
  name: string;
  picture: PictureBytes;
  isNew: boolean;
}

export interface Choice {
  chosen: ChosenDraft[];
  /** Drafts that are not in the list since nobody can say that they are to be sent. */
  passedOver: JudgedDraft[];
}

function whyNotListed(name: string, draft: JudgedDraft | undefined): string {
  if (draft === undefined) return `${name}: no draft has this name`;
  const byHand = draft.command === null ? '' : `. By itself it is sent with \`${draft.command}\``;
  return `${name}: ${draft.state.replace('-', ' ')}: ${draft.says}${byHand}`;
}

/** Throws unless each name is one of a draft that can be sent; every other one is named. */
function requireSendable(drafts: readonly JudgedDraft[], names: readonly string[]): void {
  const problems = names.flatMap((name) => {
    const same = drafts.filter((draft) => draft.name === name);
    return same.some(isToSend) ? [] : [whyNotListed(name, same[0])];
  });
  if (problems.length > 0) throw new BatchError(`These cannot be listed:\n${problems.join('\n')}`);
}

/** The drafts that `names` mean; without names every one that is new or different. */
export function chooseDrafts(
  drafts: readonly JudgedDraft[],
  pictures: ReadonlyMap<string, PictureBytes>,
  names: readonly string[],
): Choice {
  requireSendable(drafts, names);
  const isMeant = (draft: JudgedDraft): boolean => names.length === 0 || names.includes(draft.name ?? '');
  const meant = drafts.filter(isMeant);
  const chosen = meant.filter(isToSend).map(({ name, file, state }) => {
    return { name: name!, picture: pictures.get(file)!, isNew: state === 'new' };
  });
  return { chosen, passedOver: meant.filter((draft) => !isToSend(draft) && draft.state !== 'matches') };
}

const changed = (name: string): BatchError =>
  new BatchError(`${name}: somebody changed it in the catalog just now. Run the command again.`);

/** The item that has the name; it was looked up before, and must be as it was then. */
async function itemOf(catalog: Catalog, { name, picture }: ChosenDraft): Promise<MediaItem> {
  const item = await readPatiently(() => findItem(catalog, name));
  if (item === null || item.path !== name || item.state === 'trashed') throw changed(name);
  const current = item.versions.find(({ n }) => n === item.current)!;
  if (current.sha256 === picture.sha256 && current.ext === picture.ext) throw changed(name);
  return item;
}

async function entryOf({ catalog, workingNames }: BatchContext, draft: ChosenDraft): Promise<BatchEntry> {
  const { name, isNew } = draft;
  const { sha256, bytes, ext } = draft.picture;
  const listed = { name, sha256, bytes, ext };
  if (isNew) return { ...listed, replaces: null, title: null, alt: null, tags: [] };
  const item = await itemOf(catalog, draft);
  const pages = listedPages(await lookAtPages(catalog, item, await workingNames()));
  return { ...listed, replaces: { item: item.id, rev: item.rev, version: item.current }, pages };
}

export async function makeBatch(context: BatchContext, chosen: readonly ChosenDraft[]): Promise<BatchList> {
  const { origin: server, site } = context.catalog.files;
  const takenAt = new Date().toISOString();
  const entries = new Map<ChosenDraft, BatchEntry>();
  await eachOf(chosen, AT_ONCE, async (draft) => void entries.set(draft, await entryOf(context, draft)));
  return { schema: BATCH_SCHEMA, server, site, takenAt, pictures: chosen.map((draft) => entries.get(draft)!) };
}

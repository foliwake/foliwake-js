// What `foliwake asset send` would do with each picture of a list, looked at before anything is sent: the draft, the
// name, what the server would refuse, and the pages. The list says what a person saw; whatever is not so any more is
// refused, and nothing here changes the catalog.
import { sizeText } from '../files/transfer-text.js';
import type { DraftsFolder } from '../local-runtime.js';
import { type Catalog, findItem } from './add-item.js';
import { BatchError, type BatchEntry, type BatchList, type ReplacingEntry, isReplacing } from './batch-list.js';
import { type LookedAt, lookAtPages, pagesNotListed } from './batch-pages.js';
import { type Planned, askCreatePlan, whyNotNew } from './create-plan.js';
import { type DraftFile, listDrafts } from './draft-files.js';
import { readDraft } from './draft-states.js';
import { aNounOf, laterFormatOf } from './item-kinds.js';
import { ALL_PAGES } from './replace-guard.js';
import { readPatiently } from './requests.js';
import { eachOf } from './several.js';
import { type SiteItem, askNames, otherWords, showsPicture, trashedName } from './site-names.js';
import type { PictureUsage } from './usage.js';
import { savedTags, wordProblems } from './word-rules.js';
import type { WorkingNames } from './working-uses.js';

const AT_ONCE = 4;

/** `there`: the name shows the picture already, and nothing is sent for it. */
export type BatchState = 'new' | 'replace' | 'there' | 'refused';

export interface CheckedEntry {
  entry: BatchEntry;
  state: BatchState;
  /** Why it is refused. */
  why?: string;
  notes: string[];
  /** The draft of the name; null: there is none. */
  draft: DraftFile | null;
  /** For a replacement: where the picture is used now. */
  usage?: PictureUsage;
}

export interface BatchContext {
  catalog: Catalog;
  folder: DraftsFolder;
  /** The names in the working files, read once when a picture is to be replaced. */
  workingNames: () => Promise<WorkingNames>;
  /** Also replace pictures of which not every page is known. */
  allPages: boolean;
  /** The usage that was looked at already; without it each step looks by itself. */
  lookedAt?: LookedAt;
}

const NEW_LIST = 'make a new list';

/** A picture may be refused for its file and for its name: both are told. */
function refuse(checked: CheckedEntry, why: string): void {
  checked.state = 'refused';
  checked.why = checked.why === undefined ? why : `${checked.why}; ${why}`;
}

/** Throws when the list is for another site than the one the command works on. */
export function requireTarget({ server, site }: BatchList, { files }: Catalog): void {
  if (server === files.origin && site === files.site) return;
  const [listed, chosen] = [`site ${site} on ${server}`, `site ${files.site} on ${files.origin}`];
  throw new BatchError(`The list is for ${listed}, and the command is for ${chosen}. Nothing was sent.`);
}

/** The draft of a name, as `foliwake dev` would take it; else a file that may have been meant for it. */
function draftOf(drafts: readonly DraftFile[], name: string): DraftFile | null {
  const same = drafts.filter((draft) => draft.name === name);
  return same.find(({ problem }) => problem === null) ?? same[0] ?? null;
}

async function draftProblem(folder: DraftsFolder, draft: DraftFile | null, entry: BatchEntry): Promise<string | null> {
  if (draft === null) return `its draft is not in ${folder.shown} any more`;
  const picture = await readDraft(folder, draft);
  if (typeof picture === 'string') return `${draft.file}: ${picture}`;
  const isListed = picture.sha256 === entry.sha256 && picture.ext === entry.ext && picture.bytes === entry.bytes;
  return isListed ? null : `${draft.file} is not the picture of the list: ${NEW_LIST}`;
}

/** Whether the catalog shows the listed picture under its name; a replacement also in the listed item. */
export function isInPlace(entry: BatchEntry, there: SiteItem | undefined): boolean {
  if (there === undefined || there.state === 'trashed' || there.path !== entry.name) return false;
  return showsPicture(entry, there) && (entry.replaces === null || there.id === entry.replaces.item);
}

const CHANGED = `somebody changed it since the list was made: ${NEW_LIST}`;

/** Why the name cannot get the picture, by what it finds now; null: it can. */
function nameProblem(catalog: Catalog, { name, replaces }: BatchEntry, there: SiteItem | undefined): string | null {
  if (there?.state === 'trashed') return trashedName(catalog, there);
  if (there !== undefined && there.path !== name) {
    return `this is a former name of ${there.path}: rename the draft, and ${NEW_LIST}`;
  }
  if (there !== undefined && there.kind !== 'image') {
    return `the site has ${aNounOf(there.kind)} of this name: rename the draft, and ${NEW_LIST}`;
  }
  if (replaces === null) return there === undefined ? null : `the site has another picture of this name: ${NEW_LIST}`;
  if (there === undefined) return `the site has no picture of this name any more: ${NEW_LIST}`;
  const { item, rev, version } = replaces;
  return there.id === item && there.rev === rev && there.current.n === version ? null : CHANGED;
}

/** Which of the listed words a new picture did not get, since the catalog had it already with others. */
export function wordsNote(entry: BatchEntry, there: Pick<SiteItem, 'title' | 'alt' | 'tags'>): string[] {
  if (isReplacing(entry)) return [];
  const { title, alt } = entry;
  const tags = entry.tags.length === 0 ? undefined : savedTags(entry.tags);
  const given = { title: title ?? undefined, alt: alt ?? undefined, tags };
  const differs = otherWords(given, there);
  return differs.length === 0 ? [] : [`other ${differs.join(', ')} in the site, left alone`];
}

const NO_ALT = 'warning: no alt text, for people who do not see it ("" says that the picture is decorative)';

/** The first look: what the name says. */
function lookAt(catalog: Catalog, entry: BatchEntry, there: SiteItem | undefined, draft: DraftFile | null) {
  const checked: CheckedEntry = { entry, state: isReplacing(entry) ? 'replace' : 'new', notes: [], draft };
  if (isInPlace(entry, there)) return { ...checked, state: 'there' as const, notes: wordsNote(entry, there!) };
  const why = nameProblem(catalog, entry, there);
  if (why !== null) refuse(checked, why);
  else if (!isReplacing(entry) && entry.alt === null) checked.notes.push(NO_ALT);
  return checked;
}

function refuseWords(all: readonly CheckedEntry[]): void {
  for (const checked of all) {
    const problems = isReplacing(checked.entry) ? [] : wordProblems(checked.entry);
    if (problems.length > 0) refuse(checked, problems.join('; '));
  }
}

const SECOND_ITEM = 'To make a second item of it on purpose, use `asset add --allow-duplicate`';

/** Two new items of one picture, or a new one beside a replacement: which of them the catalog takes would be chance. */
export function refuseTwice(all: readonly CheckedEntry[]): void {
  for (const checked of all.filter(({ state }) => state === 'new')) {
    const { name, sha256 } = checked.entry;
    const other = all.find(({ entry }) => entry.name !== name && entry.sha256 === sha256);
    if (other === undefined) continue;
    refuse(checked, `${other.entry.name} of this list has the same picture. ${SECOND_ITEM}`);
  }
}

function whyNotSent(catalog: Catalog, entry: BatchEntry, planned: Planned): string | null {
  if (planned.outcome === 'new' || (isReplacing(entry) && planned.problem === null)) return null;
  if (planned.outcome !== 'duplicate') return whyNotNew(catalog, entry, planned);
  return `the site has this picture as ${planned.item?.path ?? 'another item'}. ${SECOND_ITEM}`;
}

/** What a server may refuse before it has the bytes: a new picture, and one of a format that it may not know yet. */
const isAskedAbout = ({ state, entry }: CheckedEntry): boolean =>
  state === 'new' || (state === 'replace' && laterFormatOf(entry) !== null);

async function askTheServer(catalog: Catalog, all: readonly CheckedEntry[]): Promise<void> {
  const asked = all.filter(isAskedAbout);
  const answers = await askCreatePlan(
    catalog,
    asked.map(({ entry }) => entry),
  );
  for (const [at, checked] of asked.entries()) {
    const why = whyNotSent(catalog, checked.entry, answers[at]!);
    if (why !== null) refuse(checked, why);
  }
}

/** So many pages are named in a refusal; the answer of --json has all. */
const NAMED_MAX = 10;

function someOf(pages: readonly string[]): string {
  const more = pages.length > NAMED_MAX ? ` and ${pages.length - NAMED_MAX} more` : '';
  return `${pages.slice(0, NAMED_MAX).join(', ')}${more}`;
}

/** The pages of a replacement: none may be there that the list does not have. */
async function lookAtUse(context: BatchContext, checked: CheckedEntry, entry: ReplacingEntry): Promise<void> {
  const { catalog, allPages } = context;
  const { item: id, rev, version } = entry.replaces;
  // Read as a whole: only so are its former names known, by which working files may name it.
  const item = await readPatiently(() => findItem(catalog, `~${id}`));
  const isAsListed = item?.rev === rev && item.current === version && item.path === entry.name;
  if (!isAsListed) return refuse(checked, CHANGED);
  const usage = await lookAtPages(context, item);
  checked.usage = usage;
  const others = pagesNotListed(entry.pages, usage);
  if (others.length > 0) {
    return refuse(checked, `used where the list does not say, on ${someOf(others)}: ${NEW_LIST}`);
  }
  if (usage.complete && entry.pages.complete) return;
  const when = usage.complete ? 'were known when the list was made' : 'are known';
  const why = `not all pages that use it ${when}`;
  if (allPages) checked.notes.push(why);
  else refuse(checked, `${why}. ${ALL_PAGES} sends it all the same`);
}

/**
 * What is to be done with each picture of the list, in its order. `isOneList` false: the entries are not sent together
 * as they are, so none is refused for another of them.
 */
export async function checkBatch(
  context: BatchContext,
  entries: readonly BatchEntry[],
  { isOneList = true }: { isOneList?: boolean } = {},
): Promise<CheckedEntry[]> {
  const { catalog, folder } = context;
  const drafts = listDrafts(folder);
  const { names, maxBytes } = await askNames(
    catalog,
    entries.map(({ name }) => name),
  );
  const all = entries.map((entry) => lookAt(catalog, entry, names.get(entry.name), draftOf(drafts, entry.name)));
  await eachOf(all, AT_ONCE, async (checked) => {
    const problem = await draftProblem(folder, checked.draft, checked.entry);
    if (problem !== null) refuse(checked, problem);
  });
  refuseWords(all);
  for (const checked of all.filter(isToBeSent)) {
    const { bytes } = checked.entry;
    if (bytes > maxBytes) refuse(checked, `it has ${sizeText(bytes)}, the site takes at most ${sizeText(maxBytes)}`);
  }
  if (isOneList) refuseTwice(all);
  await askTheServer(catalog, all);
  await eachOf(all.filter(isToBeSent), AT_ONCE, async (checked) => {
    if (isReplacing(checked.entry)) await lookAtUse(context, checked, checked.entry);
  });
  return all;
}

/** Whether a request is to be made for the picture. */
export const isToBeSent = ({ state }: CheckedEntry): boolean => state === 'new' || state === 'replace';

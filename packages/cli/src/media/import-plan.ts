// What an import would do with each item of a list, given what the names of the list mean in the site now. Nothing is
// asked or sent here.
//
// A former name comes along: the item is made under its former names one after the other and moved on, its own name
// last, so each of them still finds it. An import that was stopped leaves items under a former name, or with some of
// their versions. Such an item is told from the site's own by three signs together: it was made after the export was
// taken, with the words of the list, and its versions are the first ones of the list.
import type { ResolvedItem, VersionFile } from './ask-versions.js';
import type { ExportList, ListedItem, ListedVersion } from './export-list.js';

/** A version whose picture the folder has. */
export type HeldVersion = ListedVersion & { file: string };

/** An item of the site, with what a decision about it needs. */
export interface SiteItem extends Pick<ResolvedItem, 'id' | 'path' | 'rev' | 'title' | 'alt' | 'tags'> {
  current: VersionFile;
  /** The oldest first. */
  versions: readonly VersionFile[];
  /** Whether these are all versions. */
  isWhole: boolean;
  /** When it was made; null: not asked. */
  createdAt: string | null;
}

export type Word = 'title' | 'alt' | 'tags';

/** What is to be sent for one item: the versions to add and the names to give it, the last one its own. */
export interface Work {
  /** The item to go on with; null: a new one is made under the first name with the first version. */
  from: SiteItem | null;
  versions: HeldVersion[];
  names: string[];
  words: Word[];
}

/**
 * `new`, `unfinished` (of an import that was stopped), `new-version` and `words` have work; `there`: the site has the
 * picture under the name; `different`: it has another one there; `refused`: see `why`.
 */
export type State = 'new' | 'unfinished' | 'new-version' | 'words' | 'there' | 'different' | 'refused';

export interface Decision {
  state: State;
  item: ListedItem;
  work: Work | null;
  why?: string;
  code?: string;
  /** What will not be as in the list. */
  notes: string[];
  /** The words of the site's item that differ and stay. */
  differs: Word[];
}

export interface ImportOptions {
  newVersions: boolean;
  setTexts: boolean;
}

/** The versions to have, in order; the current one last, also when the list has a later one. */
export function versionsToHave({ versions, current }: ListedItem): HeldVersion[] {
  const held = versions.filter((version): version is HeldVersion => version.file !== null);
  const last = held.find(({ n }) => n === current);
  return last === undefined || held.at(-1) === last ? held : [...held, last];
}

export const isSameFile = (a: Omit<VersionFile, 'n'> | undefined, b: Omit<VersionFile, 'n'> | undefined): boolean =>
  a !== undefined && b !== undefined && a.sha256 === b.sha256 && a.ext === b.ext;

/** Whether the item's versions are the first of `wanted`, all of them told. */
function isBeginning({ current, versions, isWhole }: SiteItem, wanted: readonly HeldVersion[]): boolean {
  if (!isWhole || versions.length > wanted.length || versions.at(-1)?.n !== current.n) return false;
  return versions.every((version, at) => isSameFile(version, wanted[at]));
}

/** An alt text in one form: no language is no text, and the order of languages says nothing. */
function altForm(alt: ListedItem['alt']): string {
  if (alt === null || typeof alt === 'string') return JSON.stringify(alt);
  const texts = Object.entries(alt).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(texts.length === 0 ? null : texts);
}

type Words = Pick<ListedItem, Word>;

const wordForms = ({ title, alt, tags }: Words): Record<Word, string> => ({
  title,
  alt: altForm(alt),
  tags: JSON.stringify([...tags].sort()),
});

/** The words in which two items differ. */
export function differingWords(a: Words, b: Words): Word[] {
  const [one, other] = [wordForms(a), wordForms(b)];
  return (['title', 'alt', 'tags'] as const).filter((word) => one[word] !== other[word]);
}

/** Two computers may tell the time this much apart. */
const CLOCKS_APART_MS = 5 * 60 * 1000;

/** Whether an item is what an import of this list left when it was stopped. */
function isLeftHalf(there: SiteItem, item: ListedItem, takenAt: string): boolean {
  if (there.createdAt === null) return false;
  const isLater = Date.parse(there.createdAt) >= Date.parse(takenAt) - CLOCKS_APART_MS;
  return isLater && differingWords(there, item).length === 0 && isBeginning(there, versionsToHave(item));
}

/** What each name of a list means in the site; null: nothing. */
export type SiteNames = ReadonlyMap<string, SiteItem | null>;

/** What the names of one item mean: its own, and the former ones. */
interface Found {
  own: SiteItem | null;
  former: { name: string; there: SiteItem | null }[];
}

const foundFor = ({ name, formerNames }: ListedItem, names: SiteNames): Found => ({
  own: names.get(name) ?? null,
  former: formerNames.map((former) => ({ name: former, there: names.get(former) ?? null })),
});

/**
 * Whether the time an item was made matters: when it has no picture of the list's name, or not all versions. Only then
 * is it asked for, by a request of its own.
 */
export function needsTime(item: ListedItem, names: SiteNames): SiteItem[] {
  const { own, former } = foundFor(item, names);
  const wanted = versionsToHave(item);
  const isOpen = (there: SiteItem): boolean => isBeginning(there, wanted) && differingWords(there, item).length === 0;
  if (own !== null) return isOpen(own) && own.versions.length < wanted.length ? [own] : [];
  return [...new Set(former.map(({ there }) => there))].filter(
    (there) => there !== null && isOpen(there),
  ) as SiteItem[];
}

const decision = (state: State, item: ListedItem, more: Partial<Decision> = {}): Decision => ({
  state,
  item,
  work: null,
  notes: [],
  differs: [],
  ...more,
});

const takenNote = (name: string, { path }: SiteItem): string =>
  `the former name ${name} is not taken along: it finds ${path === name ? 'another item' : `"${path}"`} in the site`;

const lostNote = ({ n, problem }: ListedVersion): string =>
  `version ${n} is left out: the export could not get it${problem === undefined ? '' : ` (${problem})`}`;

const lostNotes = ({ versions }: ListedItem): string[] => versions.filter(({ file }) => file === null).map(lostNote);

/** The name is free: a new item, or the one a stopped import left under a former name. */
function decideFree(item: ListedItem, { former }: Found, takenAt: string): Decision {
  const wanted = versionsToHave(item);
  const left = former.find(({ there }) => there !== null && isLeftHalf(there, item, takenAt))?.there ?? null;
  const others = former.filter(({ there }) => there !== null && there.id !== left?.id);
  const same = others.find(({ there }) => isSameFile(there!.current, wanted.at(-1)))?.there;
  if (left === null && same) {
    const why = `the site has this picture as "${same.path}"; rename it: foliwake asset mv ${same.path} ${item.name}`;
    return decision('refused', item, { why });
  }
  const free = former.filter(({ there }) => there === null).map(({ name }) => name);
  const notes = [...lostNotes(item), ...others.map(({ name, there }) => takenNote(name, there!))];
  const versions = wanted.slice(left?.versions.length ?? 0);
  const work = { from: left, versions, names: [...free, item.name], words: [] };
  return decision(left === null ? 'new' : 'unfinished', item, { work, notes });
}

function thereNotes(item: ListedItem, own: SiteItem, { former }: Found): string[] {
  const wanted = versionsToHave(item);
  const isAsListed = wanted.length === own.versions.length && isBeginning(own, wanted);
  const missing = former.filter(({ there }) => there?.id !== own.id).map(({ name }) => name);
  return [
    ...(own.path === item.name ? [] : [`it is called "${own.path}" now; ${item.name} still finds it`]),
    ...(wanted.length > 1 && !isAsListed ? ['its earlier versions are not those of the export'] : []),
    ...(missing.length > 0 ? [`former names that do not find it: ${missing.join(', ')}`] : []),
  ];
}

/** The name shows an item of the site. */
function decideTaken(item: ListedItem, own: SiteItem, found: Found, takenAt: string, options: ImportOptions): Decision {
  const wanted = versionsToHave(item);
  const isBegun = isBeginning(own, wanted);
  if (isBegun && own.versions.length < wanted.length && isLeftHalf(own, item, takenAt)) {
    const work = { from: own, versions: wanted.slice(own.versions.length), names: [], words: [] };
    return decision('unfinished', item, { work, notes: lostNotes(item) });
  }
  const words = differingWords(own, item);
  const set = options.setTexts ? words : [];
  const differs = options.setTexts ? [] : words;
  if (isSameFile(own.current, wanted.at(-1))) {
    const notes = thereNotes(item, own, found);
    if (set.length === 0) return decision('there', item, { notes, differs });
    return decision('words', item, { work: { from: own, versions: [], names: [], words: set }, notes });
  }
  if (!options.newVersions) return decision('different', item, { differs, why: 'the name shows another picture' });
  const versions = isBegun ? wanted.slice(own.versions.length) : wanted.slice(-1);
  return decision('new-version', item, { work: { from: own, versions, names: [], words: set }, differs });
}

/** What to do with one item; `damaged`: why its files cannot be used. */
export function decide(
  item: ListedItem,
  names: SiteNames,
  { takenAt }: Pick<ExportList, 'takenAt'>,
  options: ImportOptions,
  damaged: string | undefined,
): Decision {
  if (damaged !== undefined) return decision('refused', item, { why: damaged });
  const found = foundFor(item, names);
  if (found.own === null) return decideFree(item, found, takenAt);
  return decideTaken(item, found.own, found, takenAt, options);
}

// What an import does with each item of a list: `new` ones are made, `unfinished` ones of an earlier run are finished,
// and every item of the site itself is left alone. Everything is looked at here, the files, the site and what the
// server would refuse; nothing is sent.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import type { Catalog } from './add-picture.js';
import { firstRequest } from './ask-versions.js';
import type { ListedItem } from './export-list.js';
import type { ImportRecord, Known, Left, Sent } from './import-record.js';
import { digestIn } from './plain-file.js';
import { readPatiently } from './requests.js';
import { restoreCommand } from './restore-command.js';
import { eachOf } from './several.js';

const FILES_AT_ONCE = 4;
/** So many former names one picture brings: each is a change of the catalog that stays. */
const FORMER_MAX = 50;

type SiteItem = NonNullable<CoreOutput<'media.resolve'>['names'][number]['item']>;

/** What the names of the list find in the site. */
type SiteNames = ReadonlyMap<string, SiteItem>;

/** `there` and `different`: the name finds an item with the same or another picture. */
export type State = 'new' | 'unfinished' | 'there' | 'different' | 'refused';

export interface Decision {
  item: ListedItem;
  state: State;
  /**
   * What is to be done: go on with `left` (null: make the item) until it has all of `names`, the last one its own.
   * `again`: the change to the first of them was sent before.
   */
  work: { left: Left | null; again: Sent | null; names: string[] } | null;
  why?: string;
  /** What is not as in the list. */
  notes: string[];
}

/** Why the file of an item cannot be used. */
async function damageOf(root: string, { file, bytes, sha256 }: ListedItem): Promise<string | null> {
  if (file === null) return 'the export has no picture of it';
  const found = await digestIn(root, file, bytes).catch((error: unknown) => error as Error);
  if (found instanceof Error) return found.message;
  if (found === null) return `${file} is not in the folder`;
  return found.sha256 === sha256 ? null : `${file} is not the picture of the list`;
}

async function siteNames({ core, site }: Catalog, items: readonly ListedItem[]): Promise<SiteNames> {
  const names = items.flatMap(({ name, formerNames }) => [name, ...formerNames]);
  const found = new Map<string, SiteItem>();
  for (let at = 0; at < names.length;) {
    const some = firstRequest(names.slice(at));
    const answer = await readPatiently(() => core.media.resolve({ site, names: some }));
    for (const { name, item } of answer.names) if (item !== null) found.set(name, item);
    at += some.length;
  }
  return found;
}

const altForm = (alt: ListedItem['alt']): string =>
  JSON.stringify(alt === null || typeof alt === 'string' ? alt : Object.entries(alt).sort());

function wordsNote(item: ListedItem, there: SiteItem): string[] {
  const differs = [
    ...(item.title === there.title ? [] : ['title']),
    ...(altForm(item.alt) === altForm(there.alt) ? [] : ['alt text']),
    ...(JSON.stringify([...item.tags].sort()) === JSON.stringify([...there.tags].sort()) ? [] : ['tags']),
  ];
  return differs.length === 0 ? [] : [`other ${differs.join(', ')} in the site`];
}

const showsPicture = ({ sha256, ext }: ListedItem, { current }: SiteItem): boolean =>
  current.sha256 === sha256 && current.ext === ext;

const trashedName = ({ files }: Catalog, { path }: { path: string }): string =>
  `the name belongs to ${path}, which is in the trash of the site: \`${restoreCommand(path, files)}\` takes it out`;

/** One in the trash has the picture for nobody. */
const isThere = (there: SiteItem, item: ListedItem): boolean => there.state !== 'trashed' && showsPicture(item, there);

function decideTaken(item: ListedItem, there: SiteItem, names: SiteNames): Decision {
  if (!showsPicture(item, there)) return { item, state: 'different', work: null, notes: [] };
  const lacking = item.formerNames.filter((name) => names.get(name)?.id !== there.id);
  const former = lacking.length === 0 ? [] : [`it is not found by its former name ${lacking.join(', ')}`];
  return { item, state: 'there', work: null, notes: [...wordsNote(item, there), ...former] };
}

function decide(
  catalog: Catalog,
  item: ListedItem,
  names: SiteNames,
  known: Known | null,
  damage: string | null,
): Decision {
  const refused = (why: string): Decision => ({ item, state: 'refused', work: null, why, notes: [] });
  const own = names.get(item.name);
  if (own?.state === 'trashed') return refused(trashedName(catalog, own));
  if (own !== undefined) return decideTaken(item, own, names);
  if (known !== null && 'why' in known) return refused(known.why);
  const { left, again } = known ?? { left: null, again: null };
  const ownId = left?.id ?? again?.leaves.id;
  if (left === null && damage !== null) return refused(damage);
  const others = item.formerNames.filter((name) => names.has(name) && names.get(name)!.id !== ownId);
  const same = others.map((name) => names.get(name)!).find((there) => isThere(there, item));
  if (same) return refused(`the site has this picture as ${same.path}; it is left alone`);
  const isFirst = (name: string): boolean => name === again?.leaves.path;
  const free = item.formerNames.slice(0, FORMER_MAX).filter((name) => !names.has(name) && !isFirst(name));
  const notes = others.map((name) => `its former name ${name} finds another item of the site and is left out`);
  const more = item.formerNames.length - FORMER_MAX;
  if (more > 0) notes.push(`${more} of its former names are left out: an import brings ${FORMER_MAX}`);
  const first = again === null ? [] : [again.leaves.path];
  const all = isFirst(item.name) ? first : [...first, ...free, item.name]; // its own name is always the last
  return { item, state: known === null ? 'new' : 'unfinished', work: { left, again, names: all }, notes };
}

type PlanFile = CoreInput<'media.createPlan'>['files'][number];

const PLAN_FILES = 20;
/** The characters of one question: it is sent in the address. */
const PLAN_CHARS = 6_000;

/** What the server says of each new picture: its size, its kind, the right to put it there. */
async function askPlan(catalog: Catalog, decisions: readonly Decision[]): Promise<void> {
  const { core, site } = catalog;
  const fileOf = ({ item: { name, sha256, bytes, ext } }: Decision): PlanFile => ({
    path: name,
    file: { sha256, bytes, ext },
  });
  for (let at = 0; at < decisions.length;) {
    let chars = 0;
    const isFull = (each: Decision): boolean =>
      (chars += encodeURIComponent(`${JSON.stringify(fileOf(each))},`).length) > PLAN_CHARS;
    const fitting = decisions.slice(at, at + PLAN_FILES);
    const end = fitting.findIndex((each, index) => isFull(each) && index > 0);
    const some = end === -1 ? fitting : fitting.slice(0, end);
    const { files } = await readPatiently(() => core.media.createPlan({ site, files: some.map(fileOf) }));
    for (const [index, decision] of some.entries()) judge(catalog, decision, files[index]!);
    at += some.length;
  }
}

type Planned = CoreOutput<'media.createPlan'>['files'][number];

function whyNot(catalog: Catalog, { outcome, item, problem }: Planned): string {
  if (problem !== null) return `${problem.code}: ${problem.message}`;
  return outcome === 'trashed' && item !== null ? trashedName(catalog, item) : 'another item has the name now';
}

function judge(catalog: Catalog, decision: Decision, planned: Planned): void {
  const { outcome } = planned;
  if (outcome === 'new' || outcome === 'duplicate') return; // another item may show the picture: the list names both
  Object.assign(decision, { state: 'refused', work: null, why: whyNot(catalog, planned) });
}

/** The former names an item gets with this import. */
export const formerNamesOf = ({ item, work }: Decision): string[] =>
  (work?.names ?? []).filter((name) => name !== item.name);

/** What the import does with each item of the list, in its order. */
export async function planImport(
  catalog: Catalog,
  root: string,
  items: readonly ListedItem[],
  record: ImportRecord,
): Promise<Decision[]> {
  const damage = new Map<ListedItem, string | null>();
  await eachOf(items, FILES_AT_ONCE, async (item) => void damage.set(item, await damageOf(root, item)));
  const known = new Map<ListedItem, Known | null>();
  await eachOf(items, FILES_AT_ONCE, async (item) => void known.set(item, await record.recall(item.name)));
  const names = await siteNames(catalog, items);
  const decisions = items.map((item) => decide(catalog, item, names, known.get(item)!, damage.get(item)!));
  await askPlan(
    catalog,
    decisions.filter(({ state }) => state === 'new'),
  );
  return decisions;
}

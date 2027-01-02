// What an import does with each item of a list: `new` ones are made, `unfinished` ones of an earlier run are finished,
// and every item of the site itself is left alone. Everything is looked at here, the files, the site and what the
// server would refuse; nothing is sent.
import { FilesApiError } from '../files/files-http.js';
import type { Catalog } from './add-item.js';
import { type Planned, askCreatePlan, whyNotNew } from './create-plan.js';
import { type ListedItem, formatOf, isUnnamed } from './export-list.js';
import type { ImportRecord, Known, Left, Sent } from './import-record.js';
import { isDownload } from './item-kinds.js';
import { requireCatalogFiles } from './item-upload.js';
import { holdIn } from './plain-file.js';
import { problemOfFile } from './preflight.js';
import { olderThanFormat } from './refused-format.js';
import { eachOf } from './several.js';
import { type SiteItem, type SiteNames, askNames, otherWords, showsPicture, trashedName } from './site-names.js';

const FILES_AT_ONCE = 4;
/** So many former names one item brings: each is a change of the catalog that stays. */
const FORMER_MAX = 50;

/** `there` and `different`: the name finds an item with the same or another file. */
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
  /** The code of the server's refusal, for what gets past it. */
  code?: string;
  /** The file in the folder is in the way: nothing at all is imported. */
  isDamaged?: true;
  /** What is not as in the list. */
  notes: string[];
}

const KEPT_AS_FILE = '`asset add <file> --as <name> --as-file` keeps the file as a download there.';

/** Why the file of an item cannot be used: it is another one than the list says, or known here to be refused. */
async function damageOf(root: string, item: ListedItem & { file: string }): Promise<string | null> {
  const { file, bytes, sha256 } = item;
  const held = await holdIn(root, file);
  if (held === null) return `${file} is not in the folder`;
  if (held.size !== bytes || (await held.digest()).sha256 !== sha256) return `${file} is not the file of the list`;
  const problem = await problemOfFile(held, file, formatOf(item));
  if (problem === null) return null;
  return problem instanceof FilesApiError ? `${file}: ${problem.message} ${KEPT_AS_FILE}` : problem.message;
}

const hasFile = (item: ListedItem): item is ListedItem & { file: string } => item.file !== null;

/** The same for a file that cannot be read. */
const damageNamed = (root: string, item: ListedItem): Promise<string | null> | null =>
  hasFile(item) ? damageOf(root, item).catch((error: unknown) => (error as Error).message) : null;

function wordsNote(item: ListedItem, there: SiteItem): string[] {
  const differs = otherWords(item, there);
  return differs.length === 0 ? [] : [`other ${differs.join(', ')} in the site`];
}

const showsFile = (item: ListedItem, there: SiteItem): boolean =>
  showsPicture({ sha256: item.sha256, ...formatOf(item) }, there);

/** One in the trash has the file for nobody. */
const isThere = (there: SiteItem, item: ListedItem): boolean => there.state !== 'trashed' && showsFile(item, there);

function decideTaken(item: ListedItem, there: SiteItem, names: SiteNames): Decision {
  if (!showsFile(item, there)) return { item, state: 'different', work: null, notes: [] };
  const lacking = item.formerNames.filter((name) => names.get(name)?.id !== there.id);
  const former = lacking.length === 0 ? [] : [`it is not found by its former name ${lacking.join(', ')}`];
  return { item, state: 'there', work: null, notes: [...wordsNote(item, there), ...former] };
}

const UNNAMED =
  'it is only downloaded, and the list is of the first version, which does not say what extension its file had. ' +
  'Export it again with this version of the command, or add the file with `asset add --as <name>`';

function decide(
  catalog: Catalog,
  item: ListedItem,
  names: SiteNames,
  known: Known | null,
  damage: string | null,
): Decision {
  const refused = (why: string): Decision => ({ item, state: 'refused', work: null, why, notes: [] });
  if (isUnnamed(item)) return refused(UNNAMED);
  const own = names.get(item.name);
  if (own?.state === 'trashed') return refused(trashedName(catalog, own));
  if (own !== undefined) return decideTaken(item, own, names);
  if (known !== null && 'why' in known) return refused(known.why);
  const { left, again } = known ?? { left: null, again: null };
  const ownId = left?.id ?? again?.leaves.id;
  if (left === null && !hasFile(item)) return refused('the export has no file of it');
  if (left === null && damage !== null) return { ...refused(damage), isDamaged: true };
  const others = item.formerNames.filter((name) => names.has(name) && names.get(name)!.id !== ownId);
  const same = others.map((name) => names.get(name)!).find((there) => isThere(there, item));
  if (same) return refused(`the site has this file as ${same.path}; it is left alone`);
  const isFirst = (name: string): boolean => name === again?.leaves.path;
  const free = item.formerNames.slice(0, FORMER_MAX).filter((name) => !names.has(name) && !isFirst(name));
  const notes = others.map((name) => `its former name ${name} finds another item of the site and is left out`);
  const more = item.formerNames.length - FORMER_MAX;
  if (more > 0) notes.push(`${more} of its former names are left out: an import brings ${FORMER_MAX}`);
  const first = again === null ? [] : [again.leaves.path];
  const all = isFirst(item.name) ? first : [...first, ...free, item.name]; // its own name is always the last
  return { item, state: known === null ? 'new' : 'unfinished', work: { left, again, names: all }, notes };
}

const refuse = (decision: Decision, why: string): void =>
  void Object.assign(decision, { state: 'refused', work: null, why });

/** A server that knows no downloads refuses the whole question: they are refused here, and the others asked about. */
async function withoutDownloads(catalog: Catalog, decisions: readonly Decision[], error: unknown): Promise<void> {
  const downloads = decisions.filter(({ item }) => isDownload(formatOf(item)));
  const [first] = downloads;
  if (first === undefined) throw error;
  const { sha256, bytes } = first.item;
  const older = await requireCatalogFiles(catalog.files, { sha256, bytes, ...formatOf(first.item) }, error).then(
    () => null,
    (reason: Error) => reason,
  );
  if (older === null) throw error;
  for (const decision of downloads) refuse(decision, older.message);
  return askPlan(
    catalog,
    decisions.filter((decision) => !downloads.includes(decision)),
  );
}

/** Why the server does not take the file of the list as a new item. */
function whyRefused(catalog: Catalog, item: ListedItem, planned: Planned): string {
  const format = formatOf(item);
  const why = whyNotNew(catalog, format, planned);
  const isOlder = olderThanFormat(catalog.files.origin, format, planned.problem?.code ?? null) !== null;
  return isOlder ? `${why} ${KEPT_AS_FILE}` : why;
}

/** What the server says of each new file; another item may show it: the list names both. */
async function askPlan(catalog: Catalog, decisions: readonly Decision[]): Promise<void> {
  const added = decisions.map(({ item }) => {
    const { name, sha256, bytes } = item;
    return { name, sha256, bytes, ...formatOf(item) };
  });
  const answers = await askCreatePlan(catalog, added).catch((error: unknown) => error as Error);
  if (answers instanceof Error) return withoutDownloads(catalog, decisions, answers);
  for (const [index, decision] of decisions.entries()) {
    const planned = answers[index]!;
    if (planned.outcome === 'new' || planned.outcome === 'duplicate') continue;
    refuse(decision, whyRefused(catalog, decision.item, planned));
    if (planned.problem !== null) decision.code = planned.problem.code;
  }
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
  await eachOf(items, FILES_AT_ONCE, async (item) => void damage.set(item, await damageNamed(root, item)));
  const known = new Map<ListedItem, Known | null>();
  await eachOf(items, FILES_AT_ONCE, async (item) => void known.set(item, await record.recall(item.name)));
  const asked = items.flatMap(({ name, formerNames }) => [name, ...formerNames]);
  const { names } = await askNames(catalog, asked);
  const decisions = items.map((item) => decide(catalog, item, names, known.get(item)!, damage.get(item)!));
  await askPlan(
    catalog,
    decisions.filter(({ state }) => state === 'new'),
  );
  return decisions;
}

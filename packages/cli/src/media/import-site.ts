// What an import asks the site before it sends anything: what the names of the list mean now, and what the server would
// refuse of the new pictures. As few requests as it takes: names go by the hundred, files by twenty.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import type { Catalog } from './add-picture.js';
import { type ResolvedItem, firstRequest, isUnknownWord } from './ask-versions.js';
import type { ListedItem } from './export-list.js';
import { type Decision, type SiteItem, type SiteNames, needsTime, versionsToHave } from './import-plan.js';
import { readPatiently } from './requests.js';
import { eachOf } from './several.js';

const READS_AT_ONCE = 4;

function siteItemOf(item: ResolvedItem): SiteItem {
  const { id, path, rev, title, alt, tags, current, versions, versionsComplete } = item;
  const isWhole = versions !== undefined && versionsComplete !== false;
  return { id, path, rev, title, alt, tags, current, versions: versions ?? [], isWhole, createdAt: null };
}

/** An older server does not know the question about versions; it is asked without it. */
async function resolved({ core, site }: Catalog, names: string[]): Promise<CoreOutput<'media.resolve'>> {
  try {
    return await readPatiently(() => core.media.resolve({ site, names, versions: true }));
  } catch (error) {
    if (!isUnknownWord(error)) throw error;
    return readPatiently(() => core.media.resolve({ site, names }));
  }
}

/** What each name means; two names of one item give one object. */
async function namesNow(catalog: Catalog, names: readonly string[]): Promise<Map<string, SiteItem | null>> {
  const found = new Map<string, SiteItem | null>(names.map((name) => [name, null]));
  const byId = new Map<string, SiteItem>();
  for (let at = 0; at < names.length;) {
    const some = firstRequest(names.slice(at));
    for (const { name, item } of (await resolved(catalog, some)).names) {
      if (item === null) continue;
      const known = byId.get(item.id) ?? siteItemOf(item);
      byId.set(item.id, known);
      found.set(name, known);
    }
    at += some.length;
  }
  return found;
}

/** Reads an item whole: when it was made, and all its versions. */
async function readWhole({ core, site }: Catalog, there: SiteItem): Promise<void> {
  const item = await readPatiently(() => core.media.get({ site, item: `~${there.id}` }));
  const { path, rev, title, alt, tags, versions } = item;
  const current = versions.find(({ n }) => n === item.current)!;
  const whole = { path, rev, title, alt, tags, versions, current, isWhole: true, createdAt: item.created.at };
  Object.assign(there, whole);
}

/** Whether the versions of an item matter and the site did not tell them all. */
function isUntold(item: ListedItem, there: SiteItem | null | undefined): there is SiteItem {
  return there != null && !there.isWhole && versionsToHave(item).length > 1;
}

/** What the names of the items mean in the site, with what a decision needs to know of each. */
export async function askSite(catalog: Catalog, items: readonly ListedItem[]): Promise<SiteNames> {
  const names = await namesNow(
    catalog,
    items.flatMap(({ name, formerNames }) => [name, ...formerNames]),
  );
  const untold = items
    .map((item) => ({ item, there: names.get(item.name) }))
    .filter((each) => isUntold(each.item, each.there));
  await eachOf([...new Set(untold.map(({ there }) => there as SiteItem))], READS_AT_ONCE, (one) =>
    readWhole(catalog, one),
  );
  const open = new Set(items.flatMap((item) => needsTime(item, names)));
  await eachOf(
    [...open].filter(({ createdAt }) => createdAt === null),
    READS_AT_ONCE,
    (one) => readWhole(catalog, one),
  );
  return names;
}

type PlanFile = CoreInput<'media.createPlan'>['files'][number];
type PlanAnswer = CoreOutput<'media.createPlan'>['files'][number];

const PLAN_FILES = 20;
/** The characters of one plan: a query is sent in the address. */
const PLAN_CHARS = 6_000;

/** The files in the lists that one request takes each. */
function planRequests<T extends { file: PlanFile }>(files: readonly T[]): T[][] {
  const requests: T[][] = [];
  let left = 0;
  for (const each of files) {
    const chars = encodeURIComponent(`${JSON.stringify(each.file)},`).length;
    left -= chars;
    const last = requests.at(-1);
    if (last !== undefined && last.length < PLAN_FILES && left >= 0) {
      last.push(each);
      continue;
    }
    requests.push([each]);
    left = PLAN_CHARS - chars;
  }
  return requests;
}

/** One answer of the server about a picture of a decision with work. */
function judge(decision: Decision, { outcome, item, problem }: PlanAnswer): void {
  if (outcome === 'refused') {
    Object.assign(decision, { state: 'refused', work: null, why: problem?.message, code: problem?.code });
  }
  if (decision.state !== 'new') return;
  if (outcome === 'taken') {
    Object.assign(decision, { state: 'refused', work: null, why: 'another item has the name' });
  }
  const note = item === null ? 'another item shows it too' : `"${item.path}" shows it too`;
  if (outcome === 'duplicate' && !decision.notes.includes(note)) decision.notes.push(note);
}

/** Has the server look at each picture that would be added: its size, its kind and the right to put it there. */
export async function askPlan({ core, site }: Catalog, decisions: readonly Decision[]): Promise<void> {
  const files = decisions.flatMap((decision) =>
    (decision.work?.versions ?? []).map(({ sha256, bytes, ext }) => ({
      decision,
      file: { path: decision.item.name, file: { sha256, bytes, ext } },
    })),
  );
  await eachOf(planRequests(files), READS_AT_ONCE, async (some) => {
    const asked = { site, files: some.map(({ file }) => file) };
    const answer = await readPatiently(() => core.media.createPlan(asked));
    for (const [at, { decision }] of some.entries()) judge(decision, answer.files[at]!);
  });
}

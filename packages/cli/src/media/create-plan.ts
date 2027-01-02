// What the server says of new files before one is sent: their size, their kind, the right to put them there, and
// whether the name or the file is there already.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import type { Catalog } from './add-item.js';
import type { ItemFormat } from './item-kinds.js';
import { type StoredItemFile, namedFile } from './item-upload.js';
import { olderThanFormat, withoutApiAdvice } from './refused-format.js';
import { readPatiently } from './requests.js';
import { trashedName } from './site-names.js';

type PlanFile = CoreInput<'media.createPlan'>['files'][number];
export type Planned = CoreOutput<'media.createPlan'>['files'][number];

/** A file under the name it is to get. */
export type NewFile = StoredItemFile & { name: string };

const PLAN_FILES = 20;
/** The characters of one question: it is sent in the address. */
const PLAN_CHARS = 6_000;

const fileOf = ({ name, ...file }: NewFile): PlanFile => ({ path: name, file: namedFile(file) });

/** The first of `files`, at least one: as many as one question takes. */
function firstQuestion(files: readonly PlanFile[]): PlanFile[] {
  let chars = 0;
  const fitting = files.slice(0, PLAN_FILES);
  const end = fitting.findIndex((file, index) => {
    chars += encodeURIComponent(`${JSON.stringify(file)},`).length;
    return chars > PLAN_CHARS && index > 0;
  });
  return end === -1 ? fitting : fitting.slice(0, end);
}

/** The answers in the order of `added`. */
export async function askCreatePlan({ core, site }: Catalog, added: readonly NewFile[]): Promise<Planned[]> {
  const planned: Planned[] = [];
  const files = added.map(fileOf);
  while (planned.length < files.length) {
    const some = firstQuestion(files.slice(planned.length));
    const answer = await readPatiently(() => core.media.createPlan({ site, files: some }));
    if (answer.files.length !== some.length) throw new Error('The server did not answer for every file.');
    planned.push(...answer.files);
  }
  return planned;
}

/** Why a file of this format cannot be a new item. */
export function whyNotNew(catalog: Catalog, format: ItemFormat, { outcome, item, problem }: Planned): string {
  if (problem !== null) {
    const older = olderThanFormat(catalog.files.origin, format, problem.code);
    return `${problem.code}: ${older ?? withoutApiAdvice(problem.message)}`;
  }
  return outcome === 'trashed' && item !== null ? trashedName(catalog, item) : 'another item has the name now';
}

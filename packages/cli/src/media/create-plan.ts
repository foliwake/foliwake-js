// What the server says of new pictures before one is sent: their size, their kind, the right to put them there, and
// whether the name or the picture is there already.
import type { CoreInput, CoreOutput } from '@foliwake/core-contract';

import type { Catalog } from './add-picture.js';
import { readPatiently } from './requests.js';
import { trashedName } from './site-names.js';

type PlanFile = CoreInput<'media.createPlan'>['files'][number];
export type Planned = CoreOutput<'media.createPlan'>['files'][number];

/** A picture under the name it is to get. */
export interface NewPicture {
  name: string;
  sha256: string;
  bytes: number;
  ext: string;
}

const PLAN_FILES = 20;
/** The characters of one question: it is sent in the address. */
const PLAN_CHARS = 6_000;

const fileOf = ({ name, sha256, bytes, ext }: NewPicture): PlanFile => ({ path: name, file: { sha256, bytes, ext } });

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

/** The answers in the order of `pictures`. */
export async function askCreatePlan({ core, site }: Catalog, pictures: readonly NewPicture[]): Promise<Planned[]> {
  const planned: Planned[] = [];
  const files = pictures.map(fileOf);
  while (planned.length < files.length) {
    const some = firstQuestion(files.slice(planned.length));
    const answer = await readPatiently(() => core.media.createPlan({ site, files: some }));
    if (answer.files.length !== some.length) throw new Error('The server did not answer for every picture.');
    planned.push(...answer.files);
  }
  return planned;
}

/** Why a picture cannot be a new item. */
export function whyNotNew(catalog: Catalog, { outcome, item, problem }: Planned): string {
  if (problem !== null) return `${problem.code}: ${problem.message}`;
  return outcome === 'trashed' && item !== null ? trashedName(catalog, item) : 'another item has the name now';
}

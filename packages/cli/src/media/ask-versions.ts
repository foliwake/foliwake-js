// What the media catalog of one site has under given names, with the files of the versions, to compare local pictures
// with: `media.resolve` in as few requests as the server takes, none for each picture.
import type { CoreCaller, CoreOutput } from '@foliwake/core-contract';

import { CoreFailure } from '../remote/core-failure.js';
import { codeOf, readOnce } from './requests.js';

/** One version's file: two are the same picture when both fields are. */
export interface VersionFile {
  n: number;
  sha256: string;
  ext: string;
}

export interface CatalogEntry {
  /** Its name now; another one than was asked for when that is a former name. */
  path: string;
  current: VersionFile;
  /** The versions the server told, the oldest first. */
  versions: readonly VersionFile[];
  /** Whether these are all versions of the item. */
  isWhole: boolean;
}

/** `told`: `items` has every name the server answered for, null where it has no item. `untold`: there is no answer. */
export type CatalogAnswer =
  | { kind: 'told'; items: ReadonlyMap<string, CatalogEntry | null>; maxBytes: number }
  | { kind: 'untold'; error: CoreFailure };

type Resolved = CoreOutput<'media.resolve'>;
type ResolvedItem = NonNullable<Resolved['names'][number]['item']>;

/** What a server newer than the contract of this package adds to an item when it is asked for versions. */
interface History {
  versions?: readonly VersionFile[];
  /** False: the item has earlier versions than those told. */
  versionsComplete?: boolean;
}

/** The one place that reads how much of an item's history an answer has. */
function historyOf({ versions, versionsComplete }: History): Pick<CatalogEntry, 'versions' | 'isWhole'> {
  return { versions: versions ?? [], isWhole: versions !== undefined && versionsComplete !== false };
}

const entryOf = (item: ResolvedItem): CatalogEntry => ({
  path: item.path,
  current: item.current,
  ...historyOf(item as ResolvedItem & History),
});

/** The most names of one request (`media.resolve`), and of their characters: a query is sent in the address. */
const NAMES_AT_ONCE = 200;
const ADDRESS_CHARS = 6_000;

/** `names` in parts that one request takes each. */
function requestsOf(names: readonly string[]): string[][] {
  const parts: string[][] = [];
  let chars = 0;
  for (const name of names) {
    const own = encodeURIComponent(`${JSON.stringify(name)},`).length;
    const last = parts.at(-1);
    const fits = last !== undefined && last.length < NAMES_AT_ONCE && chars + own <= ADDRESS_CHARS;
    if (fits) last.push(name);
    else parts.push([name]);
    chars = fits ? chars + own : own;
  }
  return parts;
}

/** Asks for one site. A server that does not know the question about versions is asked without it from then on. */
function questionTo(core: CoreCaller, site: string): (names: string[]) => Promise<Resolved> {
  let versions: { versions?: true } = { versions: true };
  const ask = (names: string[]) => readOnce(() => core.media.resolve({ site, names, ...versions }));
  return async (names) => {
    try {
      return await ask(names);
    } catch (error) {
      if (versions.versions === undefined || codeOf(error) !== 'INVALID_INPUT') throw error;
      versions = {};
      return ask(names);
    }
  };
}

/** The items `names` (each given once) mean on `site` now. A failure of one request leaves no answer at all. */
export async function askCatalog(core: CoreCaller, site: string, names: readonly string[]): Promise<CatalogAnswer> {
  const ask = questionTo(core, site);
  const items = new Map<string, CatalogEntry | null>();
  let maxBytes = Infinity;
  try {
    for (const part of requestsOf(names)) {
      const answer = await ask(part);
      maxBytes = answer.maxBytes;
      for (const { name, item } of answer.names) items.set(name, item && entryOf(item));
    }
  } catch (error) {
    if (error instanceof CoreFailure) return { kind: 'untold', error };
    throw error;
  }
  return { kind: 'told', items, maxBytes };
}

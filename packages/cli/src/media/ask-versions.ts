// What the media catalog of one site has under given names, with the files of the versions, to compare local pictures
// with: `media.resolve` in as few requests as the server takes. The answer is whole or there is none.
import type { CoreOutput } from '@foliwake/core-contract';

import { CoreFailure } from '../remote/core-failure.js';
import { createRemoteCaller } from '../remote/remote-caller.js';
import { readOnce } from './requests.js';

/** One version's file: two are the same picture when `sha256` and `ext` are. */
export interface VersionFile {
  n: number;
  sha256: string;
  ext: string;
}

export interface CatalogEntry {
  /** Its name now; another one than was asked for when that is a former name. */
  path: string;
  kind: string;
  isTrashed: boolean;
  current: VersionFile;
  /** The versions the server told, the oldest first. */
  versions: readonly VersionFile[];
  /** Whether these are all versions of the item. */
  isWhole: boolean;
}

/** `told`: every name asked for has its item, or null. */
export type CatalogAnswer =
  | {
      kind: 'told';
      items: ReadonlyMap<string, CatalogEntry | null>;
      maxBytes: number;
      /** Whose answer it is. */
      asked: Pick<SignIn, 'origin' | 'site'>;
    }
  | { kind: 'untold'; error: unknown };

export interface SignIn {
  origin: string;
  site: string;
  token: string | null;
}

/** Who is asked: looked up again before each request, so that no answer mixes two sites. */
export type Whom = () => Promise<SignIn>;

type Resolved = CoreOutput<'media.resolve'>;
type ResolvedItem = NonNullable<Resolved['names'][number]['item']>;

function entryOf(item: ResolvedItem): CatalogEntry {
  const { path, kind, state, current, versions, versionsComplete } = item;
  const isTrashed = state === 'trashed';
  return {
    path,
    kind,
    isTrashed,
    current,
    versions: versions ?? [],
    isWhole: versions !== undefined && versionsComplete !== false,
  };
}

/** The most names of one request, and of their characters: a query is sent in the address. */
const NAMES_AT_ONCE = 200;
const ADDRESS_CHARS = 6_000;

/** The first of `names`, at least one: as many as one request takes. */
export function firstRequest(names: readonly string[]): string[] {
  let left = ADDRESS_CHARS;
  const end = names.findIndex((name, at) => {
    left -= encodeURIComponent(`${JSON.stringify(name)},`).length;
    return at === NAMES_AT_ONCE || (at > 0 && left < 0);
  });
  return names.slice(0, end === -1 ? names.length : end);
}

/** Whether a server refused a question for a word it does not know: an older one lacks the newest words. */
export function isUnknownWord(error: unknown): boolean {
  if (!(error instanceof CoreFailure) || error.coreError.code !== 'INVALID_INPUT') return false;
  const { fields } = error.coreError;
  return fields?.some(({ path, message }) => path === '' && message === 'holds an unknown key') ?? true;
}

async function askAll(whom: Whom, names: readonly string[], fetch: typeof globalThis.fetch): Promise<CatalogAnswer> {
  const items = new Map<string, CatalogEntry | null>();
  let maxBytes = 0;
  let versions: { versions?: true } = { versions: true };
  let first: string | null = null;
  let asked = { origin: '', site: '' };
  while (items.size < names.length) {
    const { origin, site, token } = await whom();
    first ??= JSON.stringify([origin, site, token]);
    if (first !== JSON.stringify([origin, site, token])) throw new Error('The link or the sign-in changed meanwhile.');
    asked = { origin, site };
    const core = createRemoteCaller({ origin, token, fetch });
    const some = firstRequest(names.slice(items.size));
    const ask = () => readOnce(() => core.media.resolve({ site, names: some, ...versions }));
    const answer = await ask().catch((error: unknown) => {
      if (versions.versions && isUnknownWord(error)) return null;
      throw error;
    });
    if (answer === null) {
      versions = {}; // the same names again, after another look at the link
      continue;
    }
    const told = new Map(answer.names.map(({ name, item }) => [name, item]));
    for (const name of some) {
      const item = told.get(name);
      if (item === undefined) throw new Error('The server did not answer for every name.');
      items.set(name, item && entryOf(item));
    }
    maxBytes = answer.maxBytes;
  }
  return { kind: 'told', items, maxBytes, asked };
}

/** The items `names` (each given once) mean now, or why nobody can tell. */
export function askCatalog(whom: Whom, names: readonly string[], fetch = globalThis.fetch): Promise<CatalogAnswer> {
  return askAll(whom, names, fetch).catch((error: unknown) => ({ kind: 'untold', error }));
}

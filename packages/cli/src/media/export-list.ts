// The list of an export of pictures (`foliwake asset export`, `foliwake asset import`): `_media.json` in the folder,
// for people to read too. No picture can have its name or lie in `_versions/`: a segment of an item path never begins
// with `_`.
import type { MediaItem } from './add-picture.js';
import { isItemPath } from './names.js';

export const LIST_SCHEMA = 'foliwake-media-export/1';
export const LIST_FILE = '_media.json';
const VERSIONS_FOLDER = '_versions';

/** One version of an item, and where its picture is in the folder. */
export interface ListedVersion {
  n: number;
  sha256: string;
  bytes: number;
  ext: string;
  /** When it was made in the catalog it comes from; an import cannot keep it. */
  at: string;
  /** Below the folder, with `/`; null: the server could not give the picture, and `problem` says why. */
  file: string | null;
  problem?: string;
}

export interface ListedItem {
  name: string;
  /** Its id in the catalog it comes from, which `asset:~<id>` names. Another catalog gives another one. */
  id: string;
  title: string;
  /** What it shows: one text, or one for each language; "" is a decorative picture, null none given. */
  alt: MediaItem['alt'];
  tags: string[];
  formerNames: string[];
  current: number;
  /** The oldest first; only the current one unless the export has all versions. */
  versions: ListedVersion[];
}

/** What an export is of. */
export interface ExportScope {
  server: string;
  site: string;
  /** The folder of the catalog it is limited to. */
  under: string | null;
  allVersions: boolean;
}

export interface ExportList extends ExportScope {
  schema: typeof LIST_SCHEMA;
  /** The moment at which the catalog was as this list says. */
  takenAt: string;
  items: ListedItem[];
}

/** An export that cannot be made or read as asked; the message says what to do. */
export class ExportError extends Error {}

/** The names Windows keeps for devices, whatever their extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** A name of the catalog as a path of files: `photos/con` is `photos/_con`, a name no item has, on every system. */
const portable = (name: string): string =>
  name
    .split('/')
    .map((segment) => (RESERVED.test(segment) ? `_${segment}` : segment))
    .join('/');

/** Where the picture of version `n` belongs. */
export function fileFor(name: string, { n, ext }: { n: number; ext: string }, isCurrent: boolean): string {
  return isCurrent ? `${portable(name)}.${ext}` : `${VERSIONS_FOLDER}/${portable(name)}/v${n}.${ext}`;
}

const EXTENSION = /^[a-z0-9]{1,16}$/;

/** As file systems see a name that do not tell capitals or the ways to write an accent apart. */
const folded = (file: string): string => file.normalize('NFKC').toLowerCase().normalize('NFKC');

function refuseOneFile(files: readonly { name: string; file: string }[]): void {
  const byFile = new Map<string, string>();
  for (const { name, file } of files) {
    const other = byFile.get(folded(file));
    if (other !== undefined) {
      throw new ExportError(`"${other}" and "${name}" would be one file here. Rename one: foliwake asset mv.`);
    }
    byFile.set(folded(file), name);
  }
}

/** Throws when a name cannot be a file, or two names would be one file on some file system. */
export function refuseUnfitNames(files: readonly { name: string; file: string; ext: string }[]): void {
  refuseOneFile(files);
  for (const { name, ext } of files) {
    if (isItemPath(name) && EXTENSION.test(ext)) continue;
    throw new ExportError(`The server named "${name}" (.${ext}), which is no name of an item. Nothing was written.`);
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isAlt = (value: unknown): boolean =>
  value === null || isText(value) || (isObject(value) && Object.values(value).every(isText));

function isVersion(value: unknown): value is ListedVersion {
  if (!isObject(value)) return false;
  const { n, sha256, bytes, ext, file } = value;
  const isFile = file === null || isText(file);
  return isCount(n) && isCount(bytes) && isFile && /^[0-9a-f]{64}$/.test(String(sha256)) && EXTENSION.test(String(ext));
}

function isVersions(value: unknown, current: unknown): boolean {
  if (!Array.isArray(value) || !value.every(isVersion)) return false;
  const numbers = value.map(({ n }) => n);
  return new Set(numbers).size === numbers.length && numbers.includes(current as number);
}

function isItem(value: unknown): value is ListedItem {
  if (!isObject(value)) return false;
  const { name, title, alt, tags, formerNames, current, versions } = value;
  if (!isText(name) || !isText(title) || !isTexts(tags) || !isTexts(formerNames)) return false;
  return isAlt(alt) && [name, ...formerNames].every(isItemPath) && isVersions(versions, current);
}

const isScope = ({ server, site, under, allVersions }: Record<string, unknown>): boolean =>
  isText(server) && isText(site) && (under === null || isText(under)) && typeof allVersions === 'boolean';

function refuseNameTwice(items: readonly ListedItem[]): void {
  const seen = new Set<string>();
  for (const name of items.flatMap(({ name, formerNames }) => [name, ...formerNames])) {
    if (seen.has(name)) throw new ExportError(`${LIST_FILE} has the name "${name}" twice.`);
    seen.add(name);
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ExportError(`${LIST_FILE} is not JSON: ${(error as Error).message}`);
  }
}

/** The scope a file of an export begins with, or null. */
export function scopeOf(value: unknown): ExportScope | null {
  if (!isObject(value) || value.schema !== LIST_SCHEMA || !isScope(value)) return null;
  const { server, site, under, allVersions } = value as unknown as ExportScope;
  return { server, site, under, allVersions };
}

/** The list a text holds; people may have edited it, so everything is looked at. */
export function parseList(text: string): ExportList {
  const value = parsed(text);
  const schema = isObject(value) ? value.schema : undefined;
  if (schema !== LIST_SCHEMA) {
    throw new ExportError(
      `${LIST_FILE} is of the format ${JSON.stringify(schema)}; this command reads ${LIST_SCHEMA}.`,
    );
  }
  const { takenAt, items } = value as Record<string, unknown>;
  const isWhole = scopeOf(value) !== null && isText(takenAt) && !Number.isNaN(Date.parse(takenAt));
  if (!isWhole || !Array.isArray(items)) throw new ExportError(`${LIST_FILE} lacks what a list of an export has.`);
  const wrong = items.findIndex((item) => !isItem(item));
  if (wrong !== -1) {
    const { name } = (items[wrong] ?? {}) as { name?: unknown };
    throw new ExportError(`${LIST_FILE}: item ${wrong + 1} (${JSON.stringify(name)}) is not as an export writes it.`);
  }
  refuseNameTwice(items as ListedItem[]);
  return value as unknown as ExportList;
}

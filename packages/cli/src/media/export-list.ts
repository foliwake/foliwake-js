// The list of an export of pictures (`foliwake asset export`, `foliwake asset import`): `_media.json` in the folder,
// for people to read too. No picture can have its name: a segment of an item path never begins with `_`. A list may
// come from anybody, so nothing of it is used before all of it was looked at.
import type { MediaItem } from './add-picture.js';
import { isItemPath } from './names.js';

export const LIST_SCHEMA = 'foliwake-media-export/1';
export const LIST_FILE = '_media.json';
/** Some ten thousand items with long texts. */
export const LIST_MAX_BYTES = 32 * 1024 * 1024;

export interface ListedItem {
  name: string;
  /** Its id in the catalog it comes from, which `asset:~<id>` names. Another catalog gives another one. */
  id: string;
  title: string;
  /** What it shows: one text, or one for each language; "" is a decorative picture, null none given. */
  alt: MediaItem['alt'];
  tags: string[];
  formerNames: string[];
  /** The number its current version had. */
  version: number;
  sha256: string;
  bytes: number;
  ext: string;
  /** Below the folder, with `/`; null: the server had no such picture any more, and the export was finished without. */
  file: string | null;
}

export interface ExportList {
  schema: typeof LIST_SCHEMA;
  server: string;
  site: string;
  /** The moment at which the catalog was as this list says. */
  takenAt: string;
  items: ListedItem[];
}

/** An export that cannot be made or read as asked; the message says what to do. */
export class ExportError extends Error {}

/** The names Windows keeps for devices, whatever their extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/** Where the picture of an item belongs: `photos/con` in `photos/_con.png`, a name no item has, on every system. */
export function fileFor(name: string, ext: string): string {
  const segments = name.split('/').map((segment) => (RESERVED.test(segment) ? `_${segment}` : segment));
  return `${segments.join('/')}.${ext}`;
}

type Fields = Record<string, unknown>;
type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isText: Check = (value) => typeof value === 'string';
const isCount: Check = (value) => Number.isSafeInteger(value) && (value as number) > 0;
const isLike =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const isName: Check = (value) => typeof value === 'string' && isItemPath(value);
const isListOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every(check);
const isAlt: Check = (value) =>
  value === null || isText(value) || (isObject(value) && Object.values(value).every(isText));

function isOrigin(value: unknown): boolean {
  if (typeof value !== 'string' || !/^https?:/.test(value)) return false;
  return URL.canParse(value) && new URL(value).origin === value;
}

const ITEM: Record<keyof ListedItem, Check> = {
  name: isName,
  id: isLike(/^[a-z0-9_]{1,40}$/),
  title: isText,
  alt: isAlt,
  tags: isListOf(isText),
  formerNames: isListOf(isName),
  version: isCount,
  sha256: isLike(/^[0-9a-f]{64}$/),
  bytes: isCount,
  ext: isLike(/^[a-z0-9]{1,16}$/),
  file: (value) => value === null || isText(value),
};

const LIST: Record<keyof ExportList, Check> = {
  schema: (value) => value === LIST_SCHEMA,
  server: isOrigin,
  site: isLike(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/),
  takenAt: isLike(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
  items: Array.isArray,
};

/** The first field that is missing, wrong or not known; null when there is none. */
function wrongField(value: Fields, checks: Readonly<Record<string, Check>>): string | null {
  const wrong = Object.keys(checks).find((key) => !Object.hasOwn(value, key) || !checks[key]!(value[key]));
  return wrong ?? Object.keys(value).find((key) => !Object.hasOwn(checks, key)) ?? null;
}

const isInPlace = ({ name, ext, file }: ListedItem): boolean => file === null || file === fileFor(name, ext);

/** Throws unless the items are what an export writes, each name given once. */
export function requireItems(items: readonly unknown[], where: string): void {
  const names = new Set<string>();
  for (const [at, value] of items.entries()) {
    const field = isObject(value) ? wrongField(value, ITEM) : 'item';
    const isFit = field === null && isInPlace(value as unknown as ListedItem);
    if (!isFit) throw new ExportError(`${where}: item ${at + 1} has no usable ${JSON.stringify(field ?? 'file')}.`);
    const { name, formerNames } = value as unknown as ListedItem;
    for (const each of [name, ...formerNames]) {
      if (names.has(each)) throw new ExportError(`${where}: the name ${each} is given twice.`);
      names.add(each);
    }
  }
}

/** The list that the bytes of `_media.json` are. */
export function parseList(bytes: Buffer): ExportList {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new ExportError(`${LIST_FILE} is not JSON.`);
  }
  if (!isObject(value)) throw new ExportError(`${LIST_FILE} is no list of an export.`);
  if (value.schema !== LIST_SCHEMA) throw new ExportError(`${LIST_FILE} is not of the format ${LIST_SCHEMA}.`);
  const field = wrongField(value, LIST);
  if (field !== null) throw new ExportError(`${LIST_FILE} has no usable ${JSON.stringify(field)}.`);
  const list = value as unknown as ExportList;
  requireItems(list.items, LIST_FILE);
  return list;
}

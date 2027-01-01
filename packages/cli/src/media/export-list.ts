// The list of an export of the media catalog (`foliwake asset export` and `import`): `_media.json` in the folder,
// for people to read too. No item can have its name: a segment of an item path never begins with `_`. A list may
// come from anybody, so nothing of it is used before all of it was looked at.
import type { MediaItem } from './add-item.js';
import {
  type Check,
  type Fields,
  isCount,
  isExtension,
  isLike,
  isListOf,
  isMoment,
  isObject,
  isOrigin,
  isSha256,
  isSiteId,
  isText,
  wrongField,
} from './field-checks.js';
import { type ItemFormat, isDownload, isOfKind, kindOf, shownExt } from './item-kinds.js';
import { isItemPath } from './names.js';

export const LIST_SCHEMA = 'foliwake-media-export/2';
/** The first version of the list, of pictures: it says neither the kind of an item nor an original extension. */
export const FIRST_SCHEMA = 'foliwake-media-export/1';
export const LIST_FILE = '_media.json';
/** Some ten thousand items with long texts. */
export const LIST_MAX_BYTES = 32 * 1024 * 1024;

export interface ListedItem {
  name: string;
  kind: string;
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
  /** The extension the author's file had, of a file that is only downloaded; null for any other (see isUnnamed). */
  original: string | null;
  /** Below the folder, with `/`; null: the server had no such file any more, and the export was finished without. */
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

/** How the file of an item is stored, as an upload and the catalog name it. */
export const formatOf = ({ ext, original }: ListedItem): ItemFormat =>
  original === null ? { ext } : { ext, original };

/** Where the file of an item belongs: `photos/con` in `photos/_con.png`, a name no item has, on every system. */
export function fileFor(name: string, ext: string): string {
  const segments = name.split('/').map((segment) => (RESERVED.test(segment) ? `_${segment}` : segment));
  return `${segments.join('/')}.${ext}`;
}

const isName: Check = (value) => typeof value === 'string' && isItemPath(value);
const isAlt: Check = (value) =>
  value === null || isText(value) || (isObject(value) && Object.values(value).every(isText));

const ITEM: Record<keyof ListedItem, Check> = {
  name: isName,
  kind: isText,
  id: isLike(/^[a-z0-9_]{1,40}$/),
  title: isText,
  alt: isAlt,
  tags: isListOf(isText),
  formerNames: isListOf(isName),
  version: isCount,
  sha256: isSha256,
  bytes: isCount,
  ext: isExtension,
  original: (value) => value === null || isExtension(value),
  file: (value) => value === null || isText(value),
};

const LIST: Record<keyof ExportList, Check> = {
  schema: (value) => value === LIST_SCHEMA,
  server: isOrigin,
  site: isSiteId,
  takenAt: isMoment,
  items: Array.isArray,
};

const isInPlace = ({ name, file, ...item }: ListedItem): boolean =>
  file === null || file === fileFor(name, shownExt(item));

/** A download of a list of the first version, which does not say what extension its file had. */
export const isUnnamed = (item: ListedItem): boolean => isDownload(item) && item.original === null;

/** The first field that does not fit the others: the kind has such files, and a download alone has an original one. */
function unfitField(item: ListedItem, isFirst: boolean): string | null {
  if (!isOfKind(item.kind, item)) return 'kind';
  if (isDownload(item) !== (item.original !== null) && !(isFirst && isUnnamed(item))) return 'original';
  return isInPlace(item) ? null : 'file';
}

/** An item of a list of the first version, with what that did not say. */
const fromFirst = (value: unknown): unknown =>
  isObject(value) && isText(value.ext)
    ? { ...value, kind: kindOf({ ext: value.ext as string }), original: null }
    : value;

const wrongItemField = (value: Fields, isFirst: boolean): string | null =>
  wrongField(value, ITEM) ?? unfitField(value as unknown as ListedItem, isFirst);

/** Throws unless the items are what an export writes, or wrote first (`isFirst`), each name given once. */
export function requireItems(items: readonly unknown[], where: string, isFirst = false): void {
  const names = new Set<string>();
  for (const [at, value] of items.entries()) {
    const field = isObject(value) ? wrongItemField(value, isFirst) : 'item';
    if (field !== null) throw new ExportError(`${where}: item ${at + 1} has no usable ${JSON.stringify(field)}.`);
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
  if (value.schema !== LIST_SCHEMA && value.schema !== FIRST_SCHEMA) {
    throw new ExportError(`${LIST_FILE} is not of the format ${LIST_SCHEMA}, or an earlier one.`);
  }
  const field = wrongField({ ...value, schema: LIST_SCHEMA }, LIST);
  if (field !== null) throw new ExportError(`${LIST_FILE} has no usable ${JSON.stringify(field)}.`);
  const isFirst = value.schema === FIRST_SCHEMA;
  const items = isFirst ? (value.items as unknown[]).map(fromFirst) : value.items;
  const list = { ...value, schema: LIST_SCHEMA, items } as unknown as ExportList;
  requireItems(list.items, LIST_FILE, isFirst);
  return list;
}

// The list of a batch (`foliwake asset send`): the draft pictures that a person approves together, what each of them
// replaces, and the pages that showed it when the list was made. A person may edit it, and it may come from anybody,
// so nothing of it is used before all of it was looked at. It names no file: the draft is the one of that name.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { MediaItem } from './add-item.js';
import {
  type Check,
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
import { isItemPath } from './names.js';
import { bytesIn } from './plain-file.js';

export const BATCH_SCHEMA = 'foliwake-picture-batch/1';
/** Hundreds of pictures that are on hundreds of pages each. */
export const BATCH_MAX_BYTES = 16 * 1024 * 1024;

/** One channel that shows the picture, and what the page is there. */
export interface ListedChannel {
  channel: 'live' | 'preview';
  path: string;
  /** The site's header or footer, which other pages show. */
  shared: 'header' | 'footer' | null;
}

export interface ListedPage {
  id: string;
  path: string;
  channels: ListedChannel[];
}

/** A working file here that names the picture; the page is null where it is not known. */
export interface ListedFile {
  file: string;
  id: string | null;
  path: string | null;
}

export interface ListedPages {
  /** False: something was not looked at when the list was made, so there may have been more. */
  complete: boolean;
  /** Those the server named. */
  site: ListedPage[];
  /** Working files that name it, by any of its names. */
  working: ListedFile[];
}

interface Listed {
  /** The name in the catalog, and of the draft. */
  name: string;
  sha256: string;
  bytes: number;
  ext: string;
}

/** A picture under a name the catalog does not have; its words may be filled in. */
export interface NewEntry extends Listed {
  replaces: null;
  /** Null: the last part of the name. */
  title: string | null;
  /** One text, or one for each language; "" is a decorative picture, null none given. */
  alt: MediaItem['alt'];
  tags: string[];
}

/** The new version of an item. It has no words: those of the item stay. */
export interface ReplacingEntry extends Listed {
  /** The item, and its revision and current version when the list was made. */
  replaces: { item: string; rev: number; version: number };
  pages: ListedPages;
}

export type BatchEntry = NewEntry | ReplacingEntry;

export interface BatchList {
  schema: typeof BATCH_SCHEMA;
  server: string;
  site: string;
  takenAt: string;
  pictures: BatchEntry[];
}

/** A batch that cannot be listed or sent as asked; the message says what to do. */
export class BatchError extends Error {}

export const isReplacing = (entry: BatchEntry): entry is ReplacingEntry => entry.replaces !== null;

const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);

const isTitle: Check = (value) => typeof value === 'string' && value.trim() !== '';

const isAlt: Check = (value) => {
  if (!isObject(value)) return isText(value);
  const texts = Object.values(value);
  return texts.length > 0 && texts.every(isText);
};

const isObjectOf =
  (checks: Readonly<Record<string, Check>>): Check =>
  (value) =>
    isObject(value) && wrongField(value, checks) === null;

const CHANNEL: Record<keyof ListedChannel, Check> = {
  channel: (value) => value === 'live' || value === 'preview',
  path: isText,
  shared: (value) => value === null || value === 'header' || value === 'footer',
};

const PAGE: Record<keyof ListedPage, Check> = {
  id: isText,
  path: isText,
  channels: isListOf(isObjectOf(CHANNEL)),
};

const FILE: Record<keyof ListedFile, Check> = { file: isText, id: orNull(isText), path: orNull(isText) };

const PAGES: Record<keyof ListedPages, Check> = {
  complete: (value) => typeof value === 'boolean',
  site: isListOf(isObjectOf(PAGE)),
  working: isListOf(isObjectOf(FILE)),
};

const REPLACES: Record<keyof ReplacingEntry['replaces'], Check> = {
  item: isLike(/^as_[a-z0-9]{1,40}$/),
  rev: isCount,
  version: isCount,
};

const LISTED: Record<keyof Listed, Check> = {
  name: (value) => typeof value === 'string' && isItemPath(value),
  sha256: isSha256,
  bytes: isCount,
  ext: isExtension,
};

const NEW: Record<keyof NewEntry, Check> = {
  ...LISTED,
  replaces: (value) => value === null,
  title: orNull(isTitle),
  alt: orNull(isAlt),
  tags: isListOf(isTitle),
};

const REPLACING: Record<keyof ReplacingEntry, Check> = {
  ...LISTED,
  replaces: isObjectOf(REPLACES),
  pages: isObjectOf(PAGES),
};

const LIST: Record<keyof BatchList, Check> = {
  schema: (value) => value === BATCH_SCHEMA,
  server: isOrigin,
  site: isSiteId,
  takenAt: isMoment,
  pictures: Array.isArray,
};

const WORDS = ['title', 'alt', 'tags'] as const;

/** Throws unless `value` is an entry; `where`: how a message names it. */
function requireEntry(value: unknown, where: string): asserts value is BatchEntry {
  if (!isObject(value)) throw new BatchError(`${where} is no picture of a list.`);
  const isNew = value.replaces === null;
  const word = isNew ? undefined : WORDS.find((each) => Object.hasOwn(value, each));
  if (word !== undefined) {
    throw new BatchError(
      `${where} replaces a picture, whose words stay: remove "${word}" (\`asset tag\` and others set it).`,
    );
  }
  const field = wrongField(value, isNew ? NEW : REPLACING);
  if (field !== null) throw new BatchError(`${where} has no usable ${JSON.stringify(field)}, or may not have it.`);
}

function requireEntries(values: readonly unknown[], shown: string): void {
  const names = new Set<string>();
  for (const [at, value] of values.entries()) {
    requireEntry(value, `${shown}: picture ${at + 1}`);
    if (names.has(value.name)) throw new BatchError(`${shown}: the name ${value.name} is given twice.`);
    names.add(value.name);
  }
}

/** The list that the bytes are; `shown`: how messages name the file. */
export function parseBatch(bytes: Buffer, shown: string): BatchList {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new BatchError(`${shown} is not JSON.`);
  }
  if (!isObject(value)) throw new BatchError(`${shown} is no list of pictures to send.`);
  if (value.schema !== BATCH_SCHEMA) throw new BatchError(`${shown} is not of the format ${BATCH_SCHEMA}.`);
  const field = wrongField(value, LIST);
  if (field !== null) throw new BatchError(`${shown} has no usable ${JSON.stringify(field)}, or may not have it.`);
  const list = value as unknown as BatchList;
  requireEntries(list.pictures, shown);
  if (list.pictures.length === 0) throw new BatchError(`${shown} lists no picture.`);
  return list;
}

const digestOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export interface ReadBatch {
  list: BatchList;
  /** The SHA-256 of the very bytes the list was read from. */
  digest: string;
}

/** Reads the list, once. */
export async function readBatch(file: string): Promise<ReadBatch> {
  const place = path.resolve(file);
  const bytes = await bytesIn(path.dirname(place), path.basename(place), BATCH_MAX_BYTES);
  if (bytes === null) throw new BatchError(`${file} is not there. \`asset send --save ${file}\` makes a list.`);
  return { list: parseBatch(bytes, file), digest: digestOf(bytes) };
}

/** Who made the list may read and change it, and nobody else on this computer: it says what the site gets next. */
const OWN_FILE = 0o600;

/** Writes a new file with the list. Answers the SHA-256 of the very bytes written. */
export async function writeBatch(file: string, list: BatchList): Promise<string> {
  const bytes = Buffer.from(`${JSON.stringify(list, null, 2)}\n`);
  if (bytes.length > BATCH_MAX_BYTES) throw new BatchError('The list would be too long: name fewer pictures.');
  parseBatch(bytes, file); // what is written can be read
  await writeFile(path.resolve(file), bytes, { flag: 'wx', mode: OWN_FILE }).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? existing(file) : error;
  });
  return digestOf(bytes);
}

export const existing = (file: string): BatchError =>
  new BatchError(`${file} exists and is not overwritten. Name another file, or remove it.`);

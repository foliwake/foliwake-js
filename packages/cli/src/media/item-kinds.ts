// What the media catalog makes of a file: the extension of the author's file decides, never a look at its bytes. A
// format the server knows gives an item of its kind, which the server checks; any other file is one that is only
// downloaded, and so is every file that the command line says to keep as one.
import path from 'node:path';

import type { CoreInput } from '@foliwake/core-contract';

import { DOWNLOAD_EXT } from '../files/acceptance.js';
import { DATA_KINDS } from '../files/data-kinds.js';
import { pictureFormatOf } from './names.js';

export type ItemKind = NonNullable<CoreInput<'media.list'>['kind']>;

/** Every kind of an item, and what one is called. */
const NOUNS: Readonly<Record<ItemKind, string>> = {
  image: 'picture',
  audio: 'recording',
  text: 'text file',
  geojson: 'GeoJSON file',
  indexed: 'indexed file',
  video: 'video',
  file: 'download',
};

export const ITEM_KINDS = Object.keys(NOUNS) as readonly ItemKind[];

/** What an item is called; one of a kind that this command does not know is a file. */
export const nounOf = (kind: string): string => (Object.hasOwn(NOUNS, kind) ? NOUNS[kind as ItemKind] : 'file');

/** The same of several. */
export const nounsOf = (kind: string): string => `${nounOf(kind)}s`;

/** The same with its article. */
export const aNounOf = (kind: string): string => `${/^[aeiou]/.test(nounOf(kind)) ? 'an' : 'a'} ${nounOf(kind)}`;

/** How a file is stored: `original` is the extension the author's file had, of a file that is only downloaded. */
export interface ItemFormat {
  ext: string;
  original?: string;
}

export const isDownload = ({ ext }: Pick<ItemFormat, 'ext'>): boolean => ext === DOWNLOAD_EXT;

const extensionOf = (file: string): string => path.extname(file).toLowerCase();

const ORIGINAL = /^[a-z0-9]{1,16}$/;

/** The original extension as the catalog takes it: `bin` for a file that has none, or another one. */
export function originalOf(file: string): string {
  const extension = extensionOf(file).slice(1);
  return ORIGINAL.test(extension) ? extension : 'bin';
}

const DATA_FORMATS = DATA_KINDS.flatMap(({ id, formats }) => formats.map((format) => ({ kind: id, ...format })));

/** The extension a data file is stored with; null for any other file. */
export function dataExtOf(file: string): string | null {
  const extension = extensionOf(file);
  const format = DATA_FORMATS.find(({ ext, aliases }) => ext === extension || aliases.includes(extension));
  return format?.ext.slice(1) ?? null;
}

/** The format of a file for the catalog; `asDownload`: only to be downloaded, whatever its extension. */
export function itemFormatOf(file: string, asDownload = false): ItemFormat {
  const ext = asDownload ? null : (pictureFormatOf(file) ?? dataExtOf(file));
  return ext === null ? { ext: DOWNLOAD_EXT, original: originalOf(file) } : { ext };
}

/** The kind of a format that this command does not know. */
const UNKNOWN_KIND = 'unknown';

/** The kind of the item that a file of this format becomes. */
export function kindOf({ ext }: Pick<ItemFormat, 'ext'>): string {
  if (ext === DOWNLOAD_EXT) return 'file';
  if (pictureFormatOf(`file.${ext}`) === ext) return 'image';
  return DATA_FORMATS.find((format) => format.ext === `.${ext}`)?.kind ?? UNKNOWN_KIND;
}

/** The picture formats that the media catalog did not take from its beginning, as a message calls their files. */
const LATER_PICTURES: Readonly<Record<string, string>> = { svg: 'SVG pictures' };

/** What files of the format are called, when a server may be too old for it; null: every media catalog takes it. */
export function laterFormatOf(format: Pick<ItemFormat, 'ext'>): string | null {
  const kind = kindOf(format);
  if (DATA_KINDS.some(({ id }) => id === kind)) return nounsOf(kind);
  return Object.hasOwn(LATER_PICTURES, format.ext) ? LATER_PICTURES[format.ext]! : null;
}

/** Whether an item of the kind can have such a file; of a kind and a format that are unknown here the server judges. */
export function isOfKind(kind: string, format: Pick<ItemFormat, 'ext'>): boolean {
  const own = kindOf(format);
  return own === UNKNOWN_KIND ? !Object.hasOwn(NOUNS, kind) : own === kind;
}

/** The extension of the file as people know it. An older server says nothing of an original one. */
export const shownExt = ({ ext, original }: { ext: string; original?: string | null }): string => original ?? ext;

/** Whether two versions are the same file: the same bytes under another original extension are another one. */
export const isSameFile = (a: VersionFile, b: VersionFile): boolean =>
  a.sha256 === b.sha256 && a.ext === b.ext && (a.original ?? null) === (b.original ?? null);

interface VersionFile {
  sha256: string;
  ext: string;
  original?: string | null;
}

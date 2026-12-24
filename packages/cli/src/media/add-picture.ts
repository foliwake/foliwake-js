// `foliwake asset add` for a picture: the bytes go through the files API, the name into the site's media catalog. The
// name is asked for first and the bytes are sent only when the server says it does not have them, so adding a stored
// picture sends nothing.
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';

import type { CoreCaller, CoreOutput } from '@foliwake/core-contract';

import { type FilesClient, call, filesUrl, unexpectedAnswer } from '../files/files-http.js';
import { changeOnce, codeOf } from './requests.js';

export type MediaItem = CoreOutput<'media.get'>;

/** The catalog of one site: core for its items, the files API for bytes. */
export interface Catalog {
  site: string;
  core: CoreCaller;
  files: FilesClient;
}

/** A picture on this computer. */
export interface Picture {
  file: string;
  format: string;
}

export interface PictureTexts {
  title?: string | undefined;
  alt?: string | undefined;
  tags?: string[] | undefined;
}

export interface AddOptions extends PictureTexts {
  /** Where the name shows another picture: make this one its new version, and set the texts given. */
  update?: boolean | undefined;
  /** A second item over a picture another item already shows. */
  allowDuplicate?: boolean | undefined;
}

/** What became of one picture. */
export interface AddedPicture {
  file: string;
  id: string;
  path: string;
  version: number;
  sha256: string;
  bytes: number;
  /** A new item; false for a new version and for an item that was as asked. */
  created: boolean;
  outcome: 'created' | 'changed' | 'unchanged';
  /** Bytes this command sent (0: the server had them). */
  sent: number;
  /** The Markdown that names the item in a page. */
  reference: string;
}

/** A picture that cannot be added as asked; the message says what to do. */
export class PictureError extends Error {}

interface Bytes {
  body: Buffer;
  id: { sha256: string; bytes: number; ext: string };
}

async function bytesOf({ file, format }: Picture): Promise<Bytes> {
  const found = await lstat(file).catch(() => null);
  if (found === null || !found.isFile()) throw new PictureError(`${file} is not a regular file.`);
  if (found.size === 0) throw new PictureError(`${file} is empty.`);
  const body = await readFile(file);
  return { body, id: { sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, ext: format } };
}

async function send(files: FilesClient, file: string, { body, id }: Bytes): Promise<void> {
  const onSent = (done: number) => files.onTransfer?.({ state: 'sending', file, done, total: id.bytes });
  const outgoing = { method: 'PUT', file: { bytes: body, onSent } };
  const answer = await call(files, `${filesUrl(files)}/${id.sha256}.${id.ext}`, outgoing);
  if (answer.status !== 'present') throw unexpectedAnswer(200, 'without saying the picture is stored');
}

/** The item a name means now, or null. */
export async function findItem({ core, site }: Catalog, name: string): Promise<MediaItem | null> {
  try {
    return await core.media.get({ site, item: name });
  } catch (error) {
    if (codeOf(error) === 'MEDIA_ITEM_UNKNOWN') return null;
    throw error;
  }
}

const currentOf = (item: MediaItem) => item.versions.find(({ n }) => n === item.current)!;

const isShown = (item: MediaItem, { id }: Bytes): boolean => {
  const { sha256, ext } = currentOf(item);
  return sha256 === id.sha256 && ext === id.ext;
};

const nameTaken = (name: string, item: MediaItem): PictureError => {
  const now = item.path === name ? '' : ` (now "${item.path}")`;
  return new PictureError(
    `"${name}"${now} shows another picture. Add --update to make this file its new version, or name it --as <name>.`,
  );
};

/** The change that makes the catalog as asked, given what the name shows now; null when it is so already. */
function changeFor(catalog: Catalog, name: string, there: MediaItem | null, bytes: Bytes, options: AddOptions) {
  const { core, site } = catalog;
  const { title, alt, tags, update, allowDuplicate } = options;
  const file = bytes.id;
  if (there === null) {
    const texts = { title, alt, tags, allowDuplicate };
    return (request: string) => core.media.create({ site, request, path: name, file, ...texts });
  }
  if (isShown(there, bytes)) return null;
  if (!update) throw nameTaken(name, there);
  return (request: string) => core.media.addVersion({ site, request, item: `~${there.id}`, rev: there.rev, file });
}

/** Sends the change, and before it the bytes when the server says it does not hold them. */
async function applied(
  catalog: Catalog,
  picture: Picture,
  bytes: Bytes,
  change: NonNullable<ReturnType<typeof changeFor>>,
) {
  let sent = 0;
  const answer = await changeOnce(async (request) => {
    try {
      return await change(request);
    } catch (error) {
      if (codeOf(error) !== 'MEDIA_FILE_NOT_STORED' || sent > 0) throw error;
      await send(catalog.files, picture.file, bytes);
      sent = bytes.id.bytes;
      return change(request);
    }
  });
  return { answer, sent };
}

/** The texts given with --update, where the item has others. */
async function withTexts({ core, site }: Catalog, item: MediaItem, { title, alt, tags }: PictureTexts) {
  const sorted = tags && [...new Set(tags)].sort();
  const same = (given: unknown, has: unknown) => given === undefined || JSON.stringify(given) === JSON.stringify(has);
  if (same(title, item.title) && same(alt, item.alt) && same(sorted, item.tags)) return null;
  const texts = { title, alt, tags: sorted };
  return changeOnce((request) => core.media.edit({ site, request, item: `~${item.id}`, rev: item.rev, ...texts }));
}

/** The Markdown of the item; an alt text in several languages is left to the page's language. */
export function referenceOf({ alt, path }: Pick<MediaItem, 'alt' | 'path'>): string {
  const text = typeof alt === 'string' ? alt.replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ') : '';
  return `![${text}](asset:${path})`;
}

/** Adds a picture under `name`: a new item, a new version with `update`, or nothing when it is there already. */
export async function addPicture(catalog: Catalog, picture: Picture, name: string, options: AddOptions = {}) {
  const bytes = await bytesOf(picture);
  const there = await findItem(catalog, name);
  const change = changeFor(catalog, name, there, bytes, options);
  const done = change === null ? null : await applied(catalog, picture, bytes, change);
  const isNew = done?.answer.outcome === 'created';
  let item = done?.answer.item ?? there!;
  let outcome: AddedPicture['outcome'] = done?.answer.outcome ?? 'unchanged';
  const texts = !isNew && options.update ? await withTexts(catalog, item, options) : null;
  if (texts !== null) {
    item = texts.item;
    outcome = 'changed';
  }
  const { sha256, bytes: size } = bytes.id;
  const added = { file: picture.file, id: item.id, path: item.path, version: item.current, sha256, bytes: size };
  const answer: AddedPicture = {
    ...added,
    created: isNew,
    outcome,
    sent: done?.sent ?? 0,
    reference: referenceOf(item),
  };
  return answer;
}

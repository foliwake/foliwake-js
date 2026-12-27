// `foliwake asset add` for a picture: the bytes go through the files API, the name into the site's media catalog. The
// name is asked for first and the bytes are sent only when the server says it does not have them, so adding a stored
// picture sends nothing.
import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';

import type { CoreCaller, CoreOutput } from '@foliwake/core-contract';

import { type FilesClient, call, filesUrl, unexpectedAnswer } from '../files/files-http.js';
import { type Tally, countedPut } from '../files/upload.js';
import { restoreCommand } from './restore-command.js';
import { type MadeRequest, changeOnce, codeOf, isOutdated, readOnce } from './requests.js';

export type MediaItem = CoreOutput<'media.get'>;

/** The catalog of one site: core for its items, the files API for bytes. */
export interface Catalog {
  site: string;
  core: CoreCaller;
  files: FilesClient;
}

/** A picture on this computer. */
export interface Picture {
  /** Its path as the report names it. */
  file: string;
  /** Where it is read, when that is another path. */
  source?: string;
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
  /** Called before an item gets another picture, and before a byte is sent; throws when it must not. */
  beforeReplace?: ((item: MediaItem) => Promise<void>) | undefined;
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
  /** The texts given that the item keeps others of: it was there already, and nothing said to update it. */
  notSet?: TextName[];
}

/** A picture that cannot be added as asked; the message says what to do. */
export class PictureError extends Error {}

/** A picture as it was read, and its name in the store. */
export interface Bytes {
  body: Buffer;
  id: { sha256: string; bytes: number; ext: string };
}

async function bytesOf({ file, source = file, format }: Picture): Promise<Bytes> {
  const found = await lstat(source).catch(() => null);
  if (found === null || !found.isFile()) throw new PictureError(`${file} is not a regular file.`);
  if (found.size === 0) throw new PictureError(`${file} is empty.`);
  const body = await readFile(source);
  return { body, id: { sha256: createHash('sha256').update(body).digest('hex'), bytes: body.length, ext: format } };
}

async function send(files: FilesClient, file: string, { body, id }: Bytes, tally: Tally): Promise<void> {
  const onProgress = (done: number) => files.onTransfer?.({ state: 'sending', file, done, total: id.bytes });
  const url = `${filesUrl(files)}/${id.sha256}.${id.ext}`;
  const answer = await countedPut({ tally, bytes: body, onProgress }, (outgoing) => call(files, url, outgoing));
  if (answer.status !== 'present') throw unexpectedAnswer(200, 'without saying the picture is stored');
}

/** The item a name means now, or null. */
export async function findItem({ core, site }: Catalog, name: string): Promise<MediaItem | null> {
  try {
    return await readOnce(() => core.media.get({ site, item: name }));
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

const nameTrashed = ({ files }: Catalog, name: string, { path }: MediaItem): PictureError => {
  const now = path === name ? '' : ` ("${path}")`;
  return new PictureError(
    `"${name}" is the name of a picture in the trash${now}. Take it out with ` +
      `\`${restoreCommand(path, files)}\`, or name this one --as <name>.`,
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
  if (there.state === 'trashed') throw nameTrashed(catalog, name, there);
  if (isShown(there, bytes)) return null;
  if (!update) throw nameTaken(name, there);
  return (request: string) => core.media.addVersion({ site, request, item: `~${there.id}`, rev: there.rev, file });
}

/** A change of the catalog, sent with the request id it is given. */
type MediaChange = (request: string) => Promise<CoreOutput<'media.create'>>;

/** Sends the change, and before it the bytes when the server says it does not hold them. */
export async function applied(
  catalog: Catalog,
  picture: Picture,
  bytes: Bytes,
  change: MediaChange,
  tally: Tally,
  request?: MadeRequest,
): Promise<CoreOutput<'media.create'>> {
  return changeOnce(
    catalog,
    async (id) => {
      try {
        return await change(id);
      } catch (error) {
        if (codeOf(error) !== 'MEDIA_FILE_NOT_STORED') throw error;
        await send(catalog.files, picture.file, bytes, tally);
        return change(id); // refused for its file again: no try follows; storage that moved asks for the bytes again
      }
    },
    request,
  );
}

/** How often the texts are sent again when somebody else changed the item meanwhile. */
const TEXT_TRIES = 5;

export type TextName = 'title' | 'alt' | 'tags';

/** The names of the texts given that the item does not have; an unordered list of tags is the same in any order. */
function textsToSet(item: MediaItem | null, { title, alt, tags }: PictureTexts): TextName[] {
  const given = { title, alt, tags: tags && [...tags].sort() };
  const has = { title: item?.title, alt: item?.alt, tags: item?.tags };
  const names = ['title', 'alt', 'tags'] as const;
  return names.filter((name) => given[name] !== undefined && JSON.stringify(given[name]) !== JSON.stringify(has[name]));
}

/**
 * The texts given with --update, where the item has others. The answer of the version may be older than the item: when
 * somebody else changed it meanwhile, it is read again, and its texts are set as long as it shows this picture.
 */
async function withTexts(catalog: Catalog, first: MediaItem, bytes: Bytes, { title, alt, tags }: PictureTexts) {
  const { core, site } = catalog;
  let item = first;
  for (let tried = 1; textsToSet(item, { title, alt, tags }).length > 0; tried += 1) {
    const { id, rev } = item;
    const edit = (request: string) => core.media.edit({ site, request, item: `~${id}`, rev, title, alt, tags });
    try {
      return (await changeOnce(catalog, edit)).item;
    } catch (error) {
      if (!isOutdated(error) || tried >= TEXT_TRIES) throw error;
      item = await readOnce(() => core.media.get({ site, item: `~${id}` }));
      if (!isShown(item, bytes))
        throw new PictureError(`${item.path} shows another picture now; its texts are not set.`);
    }
  }
  return item === first ? null : item;
}

/** The Markdown of the item; an alt text in several languages is left to the page's language. */
export function referenceOf({ alt, path }: Pick<MediaItem, 'alt' | 'path'>): string {
  const text = typeof alt === 'string' ? alt.replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ') : '';
  return `![${text}](asset:${path})`;
}

/** What is told of a picture that is in the catalog as `item`. */
function addedAs(
  picture: Picture,
  { id }: Bytes,
  item: MediaItem,
  done: Pick<AddedPicture, 'outcome' | 'sent'>,
): AddedPicture {
  const { sha256, bytes } = id;
  const added = { file: picture.file, id: item.id, path: item.path, version: item.current, sha256, bytes };
  return { ...added, created: done.outcome === 'created', ...done, reference: referenceOf(item) };
}

/**
 * Adds a picture under `name`: a new item, a new version with `update`, or nothing when it is there already. An update
 * is two changes, the version and then the texts: `progress` has the first one while the second is made.
 */
export async function addPicture(
  catalog: Catalog,
  picture: Picture,
  name: string,
  options: AddOptions,
  progress: Tally & { changed?: AddedPicture; notSet?: string[] },
): Promise<AddedPicture> {
  const bytes = await bytesOf(picture);
  const there = await findItem(catalog, name);
  const change = changeFor(catalog, name, there, bytes, options);
  if (there !== null && change !== null) await options.beforeReplace?.(there);
  if (there !== null && options.update) progress.notSet = textsToSet(there, options);
  const done = change === null ? null : await applied(catalog, picture, bytes, change, progress);
  const item = done?.item ?? there!;
  const outcome = done?.outcome ?? 'unchanged';
  const added = addedAs(picture, bytes, item, { outcome, sent: progress.sent });
  if (outcome === 'created') return added;
  if (!options.update) {
    const notSet = textsToSet(item, options);
    return notSet.length === 0 ? added : { ...added, notSet };
  }
  if (outcome === 'changed') progress.changed = added;
  const texts = await withTexts(catalog, item, bytes, options);
  return texts === null ? added : addedAs(picture, bytes, texts, { outcome: 'changed', sent: progress.sent });
}

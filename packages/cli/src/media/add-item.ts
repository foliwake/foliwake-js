// `foliwake asset add` for an item of the media catalog: the bytes go through the files API, the name into the site's
// catalog. The name is asked for first and the bytes are sent only when the server says it does not have them, so
// adding a stored file sends nothing. That is asked also of a file that the item shows already: the storage may have
// lost it.
import type { CoreCaller, CoreOutput } from '@foliwake/core-contract';

import type { FilesClient } from '../files/files-http.js';
import { HeldFile } from '../files/held-file.js';
import { requireSound } from '../files/local-check.js';
import type { Tally } from '../files/upload.js';
import { type ItemFormat, aNounOf, isSameFile, kindOf, nounOf } from './item-kinds.js';
import { type ItemFile, namedFile, requireCatalogFiles, sendItemFile, storedAgain } from './item-upload.js';
import { RefusedFormat, hasWayOut } from './refused-format.js';
import { restoreCommand } from './restore-command.js';
import { type MadeRequest, changeOnce, codeOf, isOutdated, readOnce } from './requests.js';

export type MediaItem = CoreOutput<'media.get'>;

/** The catalog of one site: core for its items, the files API for bytes. */
export interface Catalog {
  site: string;
  core: CoreCaller;
  files: FilesClient;
}

/** A file on this computer that is to be shown by an item. */
export interface ItemSource {
  /** Its path as the report names it. */
  file: string;
  /** Where it is read, when that is another path. */
  source?: string;
  format: ItemFormat;
}

export interface ItemTexts {
  title?: string | undefined;
  alt?: string | undefined;
  tags?: string[] | undefined;
}

export interface AddOptions extends ItemTexts {
  /** Where the name shows another file: make this one its new version, and set the texts given. */
  update?: boolean | undefined;
  /** A second item over a file another item already shows. */
  allowDuplicate?: boolean | undefined;
  /** Called before an item gets another file, and before a byte is sent; throws when it must not. */
  beforeReplace?: ((item: MediaItem) => Promise<void>) | undefined;
}

/** What became of one file. */
export interface AddedItem {
  file: string;
  id: string;
  path: string;
  kind: string;
  version: number;
  sha256: string;
  bytes: number;
  /** A new item; false for a new version and for an item that was as asked. */
  created: boolean;
  outcome: 'created' | 'changed' | 'unchanged';
  /** Bytes this command sent (0: the server had them). */
  sent: number;
  /** The item showed this file already, but the storage had lost it: it was sent again. */
  storedAgain?: true;
  /** The Markdown that names the item in a page. */
  reference: string;
  /** The texts given that the item keeps others of: it was there already, and nothing said to update it. */
  notSet?: TextName[];
}

/** A file that cannot be added as asked; the message says what to do. */
export class ItemError extends Error {}

/** Refuses a file that is known here to be broken, with the way out, before all of it is read. */
async function requireSoundItem(catalog: Catalog, held: HeldFile, format: ItemFormat, name: string): Promise<void> {
  try {
    await requireSound({ held, ext: format.ext });
  } catch (error) {
    if (!hasWayOut(error, format)) throw error;
    throw new RefusedFormat(error, name, (await findItem(catalog, name)) !== null, format);
  }
}

/** Reads the file for its SHA-256, in pieces: it may have any size. */
async function hashed(catalog: Catalog, { file, source = file, format }: ItemSource, name: string): Promise<ItemFile> {
  const { files } = catalog;
  const held = await HeldFile.at(source, file);
  if (held.size === 0) throw new ItemError(`${file} is empty.`);
  await requireSoundItem(catalog, held, format, name);
  files.onTransfer?.({ state: 'reading', file });
  const { sha256, size } = await held.digest();
  return { path: file, held, sha256, bytes: size, ...format };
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

const isShown = (item: MediaItem, file: ItemFile): boolean => isSameFile(currentOf(item), file);

const nowAt = (name: string, { path }: MediaItem): string => (path === name ? '' : ` (now "${path}")`);

const nameTaken = (name: string, item: MediaItem): ItemError =>
  new ItemError(
    `"${name}"${nowAt(name, item)} shows another ${nounOf(item.kind)}. Add --update to make this file its new ` +
      'version, or name it --as <name>.',
  );

const kindDiffers = (name: string, item: MediaItem, file: ItemFile): ItemError => {
  const [there, adding] = [aNounOf(item.kind), aNounOf(kindOf(file))];
  const isAsked = item.kind === 'file'; // the same command line made a download of such a file before it had a kind
  const instead = isAsked
    ? `Add --as-file to keep this file as a download too, or make it ${adding} under another name: --as <name>.`
    : 'Name it --as <name>.';
  return new ItemError(
    `"${name}"${nowAt(name, item)} is ${there}, and ${adding} cannot be a version of it. ${instead}`,
  );
};

const nameTrashed = ({ files }: Catalog, name: string, { kind, path }: MediaItem): ItemError => {
  const now = path === name ? '' : ` ("${path}")`;
  return new ItemError(
    `"${name}" is the name of ${aNounOf(kind)} in the trash${now}. Take it out with ` +
      `\`${restoreCommand(path, files)}\`, or name this one --as <name>.`,
  );
};

/** The change that makes the catalog as asked, given what the name shows now; null when it is so already. */
function changeFor(catalog: Catalog, name: string, there: MediaItem | null, adding: ItemFile, options: AddOptions) {
  const { core, site } = catalog;
  const { title, alt, tags, update, allowDuplicate } = options;
  const file = namedFile(adding);
  if (there === null) {
    const texts = { title, alt, tags, allowDuplicate };
    return (request: string) => core.media.create({ site, request, path: name, file, ...texts });
  }
  if (there.state === 'trashed') throw nameTrashed(catalog, name, there);
  if (there.kind !== kindOf(adding)) throw kindDiffers(name, there, adding);
  if (isShown(there, adding)) return null;
  if (!update) throw nameTaken(name, there);
  return (request: string) => core.media.addVersion({ site, request, item: `~${there.id}`, rev: there.rev, file });
}

/** A change of the catalog, sent with the request id it is given. */
type MediaChange = (request: string) => Promise<CoreOutput<'media.create'>>;

/**
 * What the catalog says of a file that has to be uploaded first, or whose check has not ended: the uploads have the
 * server check it, and end once it is accepted.
 */
const WANTS_FILE: ReadonlySet<string | null> = new Set(['MEDIA_FILE_NOT_STORED', 'MEDIA_FILE_NOT_VERIFIED']);

/**
 * Sends the change, and before it the bytes when the server says it does not hold them. An item is given only the bytes
 * that the file has: it is looked at before the change, and by the upload when it is over.
 */
export async function applied(
  catalog: Catalog,
  file: ItemFile,
  change: MediaChange,
  tally: Tally,
  request?: MadeRequest,
): Promise<CoreOutput<'media.create'>> {
  return changeOnce(
    catalog,
    async (id) => {
      await file.held.confirm(file.sha256);
      try {
        return await change(id);
      } catch (error) {
        await requireCatalogFiles(catalog.files, file, error);
        if (!WANTS_FILE.has(codeOf(error))) throw error;
        await sendItemFile(catalog.files, file, tally);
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
function textsToSet(item: MediaItem | null, { title, alt, tags }: ItemTexts): TextName[] {
  const given = { title, alt, tags: tags && [...tags].sort() };
  const has = { title: item?.title, alt: item?.alt, tags: item?.tags };
  const names = ['title', 'alt', 'tags'] as const;
  return names.filter((name) => given[name] !== undefined && JSON.stringify(given[name]) !== JSON.stringify(has[name]));
}

/**
 * The texts given with --update, where the item has others. The answer of the version may be older than the item: when
 * somebody else changed it meanwhile, it is read again, and its texts are set as long as it shows this file.
 */
async function withTexts(catalog: Catalog, first: MediaItem, file: ItemFile, { title, alt, tags }: ItemTexts) {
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
      if (!isShown(item, file)) {
        throw new ItemError(`${item.path} shows another ${nounOf(item.kind)} now; its texts are not set.`);
      }
    }
  }
  return item === first ? null : item;
}

/** What Markdown may read as more than itself in the brackets of a link or a picture, also in a table. */
const SPECIAL = /[\\[\]`*_<&|]/g;

/** A text for these brackets, on one line. */
const inBrackets = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(SPECIAL, '\\$&');

/** An alt text of spaces alone stays one space: with it a page says that the picture is decorative. */
const altInBrackets = (alt: string): string => (/^\s+$/.test(alt) ? ' ' : inBrackets(alt));

/**
 * The Markdown of the item in a page: a picture is shown, a file of any other kind is linked by its title, or by the
 * last part of its name when that is empty. An alt text in several languages is left to the page's language.
 */
export function referenceOf({ alt, path, kind, title }: Pick<MediaItem, 'alt' | 'path' | 'kind' | 'title'>): string {
  if (kind === 'image') return `![${typeof alt === 'string' ? altInBrackets(alt) : ''}](asset:${path})`;
  return `[${inBrackets(title) || path.split('/').at(-1)}](asset:${path})`;
}

/** What is told of a file that is in the catalog as `item`. */
function addedAs(
  file: ItemFile,
  item: MediaItem,
  done: Pick<AddedItem, 'outcome' | 'sent' | 'storedAgain'>,
): AddedItem {
  const { path: name, sha256, bytes } = file;
  const { id, path, kind, current: version } = item;
  const added = { file: name, id, path, kind, version, sha256, bytes };
  return { ...added, created: done.outcome === 'created', ...done, reference: referenceOf(item) };
}

/** Runs the change; a refusal of the file as one of its format names the way out: the same file as a download. */
async function appliedOrAdvised(
  catalog: Catalog,
  file: ItemFile,
  change: MediaChange,
  tally: Tally,
  { name, isVersion }: { name: string; isVersion: boolean },
) {
  try {
    return await applied(catalog, file, change, tally);
  } catch (error) {
    throw hasWayOut(error, file) ? new RefusedFormat(error, name, isVersion, file) : error;
  }
}

/**
 * Adds a file under `name`: a new item, a new version with `update`, or nothing when it is there already. An update
 * is two changes, the version and then the texts: `progress` has the first one while the second is made.
 */
export async function addItem(
  catalog: Catalog,
  source: ItemSource,
  name: string,
  options: AddOptions,
  progress: Tally & { changed?: AddedItem; notSet?: string[] },
): Promise<AddedItem> {
  const file = await hashed(catalog, source, name);
  const there = await findItem(catalog, name);
  const change = changeFor(catalog, name, there, file, options);
  if (there !== null && change !== null) await options.beforeReplace?.(there);
  if (there !== null && options.update) progress.notSet = textsToSet(there, options);
  const target = { name, isVersion: there !== null };
  const done = change === null ? null : await appliedOrAdvised(catalog, file, change, progress, target);
  const isAgain = change === null && (await storedAgain(catalog.files, file, progress));
  const item = done?.item ?? there!;
  const outcome = done?.outcome ?? 'unchanged';
  const how = { sent: progress.sent, ...(isAgain ? { storedAgain: true as const } : {}) };
  const added = addedAs(file, item, { outcome, ...how });
  if (outcome === 'created') return added;
  if (!options.update) {
    const notSet = textsToSet(item, options);
    return notSet.length === 0 ? added : { ...added, notSet };
  }
  if (outcome === 'changed' || isAgain) progress.changed = added; // saved, whatever becomes of the texts
  const texts = await withTexts(catalog, item, file, options);
  return texts === null ? added : addedAs(file, texts, { outcome: 'changed', ...how });
}

// What the commands about the trash ask of a server first: whether it has one.
import type { Catalog, MediaItem } from './add-picture.js';
import { isUnknownWord } from './ask-versions.js';

/** The server is older than the trash of the media catalog. */
export class NoTrash extends Error {
  constructor({ files }: Catalog) {
    super(`${files.origin} has no trash: its Foliwake engine is older than this command. Update the server.`);
  }
}

/** Whether the item is in the trash; a server that has none does not say. */
export function isTrashed(catalog: Catalog, { state }: Pick<MediaItem, 'state'>): boolean {
  if ((state as string | undefined) === undefined) throw new NoTrash(catalog);
  return state === 'trashed';
}

/** Runs a question about the trash, whose word an older server refuses. */
export async function askTrash<T>(catalog: Catalog, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    throw isUnknownWord(error) ? new NoTrash(catalog) : error;
  }
}

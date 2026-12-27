// The original of one version of an item, as the server's contract has it (docs/contracts/media-catalog.md §8 of
// foliwake/foliwake): asked for by item and version, sent whole; the caller checks its SHA-256.
import { Readable } from 'node:stream';

import { type FilesClient, FilesApiError, request, unexpectedAnswer } from '../files/files-http.js';

/** Whether a failure is about one picture: the server cannot give it, and may well give the others. */
export const isAboutOriginal = (error: unknown): boolean =>
  error instanceof FilesApiError && /^MEDIA_(ORIGINAL|ITEM|VERSION)_/.test(error.code);

/** Whether the storage did not answer for a picture that may be there all the same. */
export const isUnread = (error: unknown): boolean =>
  error instanceof FilesApiError && error.code === 'MEDIA_ORIGINAL_UNREAD';

const olderServer = (origin: string): Error =>
  new Error(`${origin} does not send originals: its Foliwake engine is older than this command. Update the server.`);

export async function readOriginal(client: FilesClient, id: string, n: number): Promise<Readable> {
  const { origin, site } = client;
  const url = `${origin}/api/sites/${encodeURIComponent(site)}/media/items/${encodeURIComponent(id)}/versions/${n}`;
  try {
    return await request(client, url, {}, async (response) => {
      if (response.body === null) throw unexpectedAnswer(response.status, 'without the bytes of the picture');
      return Readable.fromWeb(response.body as never);
    });
  } catch (error) {
    const isNoRoute = error instanceof FilesApiError && error.status === 404 && !isAboutOriginal(error);
    throw isNoRoute && error.code !== 'SITE_UNKNOWN' ? olderServer(origin) : error;
  }
}

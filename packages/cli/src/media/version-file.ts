// The file of one version of an item, as the server's API sends it: by the item and the version, never by its hash.
import { Readable } from 'node:stream';

import { type FilesClient, request, unexpectedAnswer } from '../files/files-http.js';

/** The bytes as a stream; the caller checks their SHA-256 before it keeps them. */
export function versionFile(client: FilesClient, { id, version }: { id: string; version: number }): Promise<Readable> {
  const { origin, site } = client;
  const items = `${origin}/api/sites/${encodeURIComponent(site)}/media/items`;
  const url = `${items}/${encodeURIComponent(id)}/versions/${version}`;
  return request(client, url, {}, async (response) => {
    if (response.body === null) throw unexpectedAnswer(response.status, 'without the bytes of the file');
    return Readable.fromWeb(response.body as never);
  });
}

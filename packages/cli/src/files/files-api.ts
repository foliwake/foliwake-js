// What a push from a project folder and the `asset` commands ask the engine's files API (its contract in
// foliwake/foliwake): the `check` batch (what the site's store has; nothing begun) and the download of a stored file.
// Ported from the engine's src/files/local/server-files.ts (`checkBlobs`, `downloadBlob`), which this package cannot
// import. Keep them in step. The requests are files-http.ts, uploads are upload.ts.
import { Readable } from 'node:stream';

import { isWithoutVerdict } from './file-end.js';
import { type FilesClient, FilesApiError, call, filesUrl, request, unexpectedAnswer } from './files-http.js';
import type { Wait } from './wait.js';

/** A stored file as the API names it: its SHA-256, size and extension (without the dot). */
export interface BlobId {
  sha256: string;
  bytes: number;
  ext: string;
}

/**
 * A file that is stored and not accepted yet: the server checks it whole (`verifying`), or no check of it has passed
 * (`unverified`; the code says why, where the server knows).
 */
export type Unaccepted =
  | { sha256: string; status: 'verifying'; retryAfter?: number; progress?: unknown }
  | { sha256: string; status: 'unverified'; code?: string; message?: string; retryAfter?: number };

/** One answer of a `check` batch. */
export type CheckAnswer =
  | { sha256: string; status: 'present' | 'missing' }
  | Unaccepted
  | { sha256: string; status: 'refused'; code: string; message: string };

/** At most this many objects per batch (the engine's MAX_BATCH_OBJECTS). */
export const MAX_BATCH_OBJECTS = 1000;

const CHECK_STATUSES = new Set(['present', 'missing', 'verifying', 'unverified', 'refused']);

const fitsBlob = (answer: CheckAnswer, blob: BlobId): boolean =>
  answer !== null &&
  typeof answer === 'object' &&
  answer.sha256 === blob.sha256 &&
  CHECK_STATUSES.has(answer.status) &&
  (answer.status !== 'refused' || typeof answer.code === 'string');

async function checkGroup(client: FilesClient, blobs: readonly BlobId[], wait?: Wait): Promise<CheckAnswer[]> {
  const objects = blobs.map(({ sha256, bytes, ext }) => ({ sha256, bytes, ext }));
  const json = JSON.stringify({ operation: 'check', objects });
  const answer = await call(client, `${filesUrl(client)}/batch`, { method: 'POST', json, ...(wait ? { wait } : {}) });
  const answers = answer.objects;
  const fits = Array.isArray(answers) && answers.length === blobs.length;
  if (!fits || !answers.every((each, index) => fitsBlob(each as CheckAnswer, blobs[index] as BlobId))) {
    throw unexpectedAnswer(200, 'without one answer of a known shape per file, about that file');
  }
  return answers as CheckAnswer[];
}

/**
 * The same, when the server may have no verdict on a file: it then answers the whole request so and does not say which
 * file it was. The halves are asked until it is alone; the others keep their answers.
 */
async function checkAll(client: FilesClient, blobs: readonly BlobId[]): Promise<CheckAnswer[]> {
  try {
    return await checkGroup(client, blobs);
  } catch (error) {
    if (!(error instanceof FilesApiError) || !isWithoutVerdict(error.code)) throw error;
    const { code, detail: message } = error;
    if (blobs.length === 1) return [{ sha256: blobs[0]!.sha256, status: 'unverified', code, message }];
    const middle = Math.ceil(blobs.length / 2);
    return [...(await checkAll(client, blobs.slice(0, middle))), ...(await checkAll(client, blobs.slice(middle)))];
  }
}

/** What the site's store has of each blob, in order (see CheckAnswer). Nothing is begun. */
export async function checkBlobs(client: FilesClient, blobs: readonly BlobId[]): Promise<CheckAnswer[]> {
  // An empty list asks nothing (the API takes 1 to 1000 objects).
  const answers: CheckAnswer[] = [];
  for (let at = 0; at < blobs.length; at += MAX_BATCH_OBJECTS) {
    answers.push(...(await checkAll(client, blobs.slice(at, at + MAX_BATCH_OBJECTS))));
  }
  return answers;
}

/** What the store has of one blob, asked within a waiting phase. */
export async function checkBlob(client: FilesClient, blob: BlobId, wait: Wait): Promise<CheckAnswer> {
  return (await checkGroup(client, [blob], wait))[0]!;
}

/** The stored file's bytes as a stream (the caller checks their SHA-256 before it keeps them). */
export function downloadBlob(client: FilesClient, blob: BlobId): Promise<Readable> {
  return request(client, `${filesUrl(client)}/${blob.sha256}.${blob.ext}`, {}, async (response) => {
    if (response.body === null) throw unexpectedAnswer(response.status, 'without the bytes of the file');
    return Readable.fromWeb(response.body as never);
  });
}

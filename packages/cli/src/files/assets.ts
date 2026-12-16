// `foliwake asset add` and `status` (file-layer §6.3), ported from the engine's src/files/local/assets.ts
// (foliwake/foliwake), which this package cannot import. Keep them in step. `push` is asset-push.ts, `fetch` is
// asset-fetch.ts.
//   add     reads and hashes each file (never the hash cache: the pointer is durable truth), checks an indexed one
//           whole, uploads it unless the store has it, and only after the server said `present` writes `<file>.ptr`
//           (and ignores the file in git);
//   status  what the store has of each pointer of a folder, whether the user's cache holds it, and whether a page
//           of the folder links it.
import { lstat } from 'node:fs/promises';

import { isCheckedLater } from './acceptance.js';
import { checkHere } from './check-here.js';
import type { DataFormat } from './data-kinds.js';
import { isPointerPath, pointedFormatOf, pointedPathOf } from './data-paths.js';
import { fileProblem } from './file-end.js';
import { type BlobId, type CheckAnswer, checkBlobs } from './files-api.js';
import type { FilesClient } from './files-http.js';
import { type FolderFile, fileDigest } from './folder-scan.js';
import { openBlobCache } from './local/blob-cache.js';
import { folderFiles } from './local/folder.js';
import { hasLineBreak, ignoreInGit, writePointerFile } from './local/pointer-files.js';
import { linkedPaths } from './page-links.js';
import { pointerFolderProblems } from './pointer-folders.js';
import { type Pointer, readPointerFor } from './pointer.js';
import { type Tally, uploadFile } from './upload.js';

/** What `asset add` did with one file. */
export interface AddedAsset {
  file: string;
  pointer: string;
  sha256: string;
  bytes: number;
  /** Bytes this upload sent (0: the store had the file). */
  sent: number;
  ignored: boolean;
}

/** The format of a file `asset add` may take. */
export function addableFormat(file: string): DataFormat {
  const format = pointedFormatOf(file);
  if (format === null) throw new AssetError(`${file} is not a data file of a kind Foliwake knows.`);
  if (hasLineBreak(file)) throw new AssetError(`${JSON.stringify(file)}: rename the file; its name has a line break.`);
  return format;
}

/** A file or folder an `asset` command cannot take. */
export class AssetError extends Error {}

async function requireRegularFile(file: string): Promise<void> {
  const found = await lstat(file).catch(() => null); // a link is not followed: its pointer would stand for another file
  if (found === null || !found.isFile()) throw new AssetError(`${file} is not a regular file.`);
}

/** Reads the file again after its upload: a pointer must name the bytes that are in the folder now. */
async function requireUnchanged(client: FilesClient, file: string, hashed: { sha256: string; size: number }) {
  client.onTransfer?.({ state: 'reading', file });
  const now = await fileDigest(file);
  if (now.sha256 === hashed.sha256 && now.size === hashed.size) return;
  throw new AssetError(`${file} changed while it was uploaded; no pointer written, run \`asset add\` again.`);
}

/**
 * Refuses a damaged indexed file before its bytes are sent. A large one takes minutes to check, so the server is asked
 * first: when it has the file, only its own check counts.
 */
async function checkBeforeUpload(client: FilesClient, file: string, blob: BlobId): Promise<void> {
  if (isCheckedLater(blob)) {
    const [answer] = await checkBlobs(client, [blob]);
    if (answer?.status !== 'missing') return;
  }
  await checkHere(client, file, blob.bytes);
}

/**
 * Adds one file: hash, upload unless stored, then the pointer. Nothing is written when the upload fails; `tally` has
 * the bytes it sent all the same.
 */
export async function addAsset(client: FilesClient, file: string, tally: Tally): Promise<AddedAsset> {
  const format = addableFormat(file);
  await requireRegularFile(file);
  client.onTransfer?.({ state: 'reading', file });
  const { sha256, size } = await fileDigest(file);
  const blob: BlobId = { sha256, bytes: size, ext: format.ext.slice(1) };
  if (format.validate === 'stream') await checkBeforeUpload(client, file, blob);
  await uploadFile(client, { path: file, ...blob }, { tally });
  await requireUnchanged(client, file, { sha256, size });
  const ignored = await ignoreInGit(file); // before the pointer: a refused .gitignore leaves no pointer
  const pointer = await writePointerFile(file, { sha256, bytes: size, type: format.contentType });
  return { file, pointer, sha256, bytes: size, sent: tally.sent, ignored };
}

/** One pointer of a folder, as `status` and `fetch` read it. */
export interface FolderPointer {
  /** The data path it stands for, folder-relative. */
  path: string;
  /** Its absolute path, without `.ptr`. */
  absolute: string;
  pointer: Pointer;
  ext: string;
}

async function folderPointer(file: FolderFile): Promise<FolderPointer | { problem: string }> {
  const dataPath = pointedPathOf(file.path);
  const read = await readPointerFor(file.absolute, dataPath, file.path);
  if (!read.ok) return { problem: `${file.path}: ${read.message}` };
  const absolute = pointedPathOf(file.absolute);
  return { path: dataPath, absolute, pointer: read.pointer, ext: read.format.ext.slice(1) };
}

/** Every readable pointer among the files of a folder, and the lines of those that cannot be read. */
export async function folderPointers(files: readonly FolderFile[]) {
  const pointers: FolderPointer[] = [];
  const problems: string[] = [];
  for (const file of files) {
    if (!isPointerPath(file.path)) continue;
    const found = await folderPointer(file).catch((error: unknown) => ({ problem: fileProblem(file.path, error) }));
    if ('problem' in found) problems.push(found.problem);
    else pointers.push(found);
  }
  return { pointers, problems };
}

/** The files and pointers of the folder `root`; the problems name each pointer that cannot be used. */
export async function listPointers(root: string) {
  const files = await folderFiles(root);
  const { pointers, problems } = await folderPointers(files);
  return { files, pointers, problems: [...problems, ...(await pointerFolderProblems(root))] };
}

export const blobOf = ({ pointer, ext }: FolderPointer): BlobId => ({
  sha256: pointer.sha256,
  bytes: pointer.bytes,
  ext,
});

/** One pointer's state for `asset status`. */
export interface PointerStatus {
  path: string;
  sha256: string;
  bytes: number;
  /** What the site's store has: present, missing, refused, or stored with its whole check running or not passed. */
  store: CheckAnswer['status'];
  /** The server's code, where it gives one. */
  code?: string;
  /** The user's cache holds the bytes. */
  cached: boolean;
  /** No page of the folder links it; false when a page could not be read, which may link it. */
  unused: boolean;
}

const codeOf = (answer: CheckAnswer): { code?: string } =>
  'code' in answer && answer.code !== undefined ? { code: answer.code } : {};

/** The state of every pointer of the folder. Asks the server with a `check` batch: nothing is begun there. */
export async function assetStatus(client: FilesClient, root: string) {
  const { files, pointers, problems } = await listPointers(root);
  const answers = await checkBlobs(client, pointers.map(blobOf));
  const { linked, isComplete } = await linkedPaths(files, problems);
  const cache = openBlobCache();
  const states: PointerStatus[] = [];
  for (const [index, each] of pointers.entries()) {
    const { sha256, bytes } = each.pointer;
    const answer = answers[index]!;
    const cached = await cache.has(sha256, bytes);
    const unused = isComplete && !linked.has(each.path);
    states.push({ path: each.path, sha256, bytes, store: answer.status, ...codeOf(answer), cached, unused });
  }
  return { states, problems };
}

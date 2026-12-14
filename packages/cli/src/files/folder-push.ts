// What `foliwake preview` pushes of content/ (file-layer §8.4, slice 4d), ported from the engine's
// src/files/local/folder-assets.ts (`planFolder`, `ensureBlobs`, `pushFolder`; foliwake/foliwake), which this package
// cannot import. Keep them in step.
//   - Every pointer file (`<file>.ptr`) and every data file over the threshold stands for a blob the site's store
//     must hold. A real file beside its pointer is never sent: the pointer stands for it, and it is used only as the
//     local copy to upload, when its size and SHA-256 are the pointer's (CONTENT_POINTER_MISMATCH otherwise).
//   - One `check` batch asks which blobs are stored; the missing ones are uploaded from their local copy (the server
//     decides how: one PUT, multipart or spooled). Only then does the push carry pointers in their place.
//   - Pages, images, small data files, companion records, narration sidecars and prepared companion files go inline.
// The engine keeps a hash cache; this port does not (its trust rules need allow-listed file systems, sub-second ctime
// and signed entries): every large file and every local copy is read and hashed on each preview.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { isPointerPath, isPushedFile, pointedFormatOf, pointedPathOf, pointerPathOf } from './data-paths.js';
import { type BlobId, type FilesClient, FilesApiError, checkBlobs } from './files-api.js';
import { pointerBytes, readPointerFor } from './pointer.js';
import { uploadFile } from './upload.js';

/** Data files above this size go by pointer in a push (the engine's ASSET_THRESHOLD_BYTES). */
export const ASSET_THRESHOLD_BYTES = 256 * 1024;

/** A name `sources.push` takes: no hidden name, at most 100 characters (the engine's push schema SEGMENT). */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/** One file of the content folder: folder-relative `/` path, absolute path and size. */
export interface FolderFile {
  path: string;
  absolute: string;
  size: number;
}

/** A blob a push relies on. */
export interface AssetBlob extends BlobId {
  /** The data path it stands for, folder-relative. */
  path: string;
  type: string;
  /** A local copy with exactly these bytes (absolute path), or null: the pointer alone. */
  local: string | null;
  /** True: the folder holds its pointer file; false: a large real file without one. */
  pointed: boolean;
}

/** Where a blob ended: stored before, uploaded now, missing with no local copy, or refused by the server. */
export interface AssetOutcome {
  blob: AssetBlob;
  state: 'present' | 'uploaded' | 'missing' | 'refused';
  code?: string;
  message?: string;
}

/** The folder split into what a push carries as it is and the blobs it relies on, and what cannot be used. */
export interface FolderPlan {
  inline: FolderFile[];
  blobs: AssetBlob[];
  problems: string[];
}

/** The pushed files of a folder that a push could not carry: the problems, one per line. */
export class FolderPushError extends Error {
  constructor(readonly problems: string[]) {
    super(`The folder cannot be pushed:\n${problems.map((line) => `  ${line}`).join('\n')}`);
  }
}

/**
 * The files of `root` a push carries: real files whose names `sources.push` takes, no hidden name, no symbolic link
 * (a link is not followed, so it never leaves the folder), sorted by path.
 */
export async function folderFiles(root: string): Promise<FolderFile[]> {
  const out: FolderFile[] = [];
  async function walk(dir: string, relative: string[]): Promise<void> {
    for (const name of (await readdir(dir)).sort()) {
      if (!SEGMENT.test(name)) continue;
      const absolute = path.join(dir, name);
      const info = await lstat(absolute);
      const rel = [...relative, name];
      if (info.isDirectory()) await walk(absolute, rel);
      else if (info.isFile() && isPushedFile(name)) out.push({ path: rel.join('/'), absolute, size: info.size });
    }
  }
  await walk(root, []);
  return out;
}

/** The size and SHA-256 of a file, read in pieces (a large file is never held whole). */
export async function fileDigest(file: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { size, sha256: hash.digest('hex') };
}

const extOf = (format: { ext: string }): string => format.ext.slice(1);

async function pointerBlob(file: FolderFile, local: FolderFile | undefined): Promise<AssetBlob | { problem: string }> {
  const dataPath = pointedPathOf(file.path);
  const read = await readPointerFor(file.absolute, dataPath, file.path);
  if (!read.ok) return { problem: `${file.path}: ${read.code}: ${read.message} ${read.fix}` };
  const { pointer, format } = read;
  const blob = { path: dataPath, ...pointer, ext: extOf(format), pointed: true };
  if (local === undefined) return { ...blob, local: null };
  const hashed = await fileDigest(local.absolute);
  if (hashed.sha256 !== pointer.sha256 || hashed.size !== pointer.bytes) {
    const fix = 'run `foliwake asset add` for it, or remove the file or its pointer';
    return { problem: `CONTENT_POINTER_MISMATCH: ${dataPath} is not the file its pointer names; ${fix}` };
  }
  return { ...blob, local: local.absolute };
}

async function largeBlob(file: FolderFile, format: { ext: string; contentType: string }): Promise<AssetBlob> {
  const { sha256, size } = await fileDigest(file.absolute);
  const type = format.contentType;
  return { path: file.path, sha256, bytes: size, ext: extOf(format), type, local: file.absolute, pointed: false };
}

/** Whether the pointer a push makes for a large file has a name `sources.push` takes. */
const pointerNameFits = (file: string): boolean => SEGMENT.test(path.posix.basename(pointerPathOf(file)));

const LONG_NAME = 'its name is too long to carry a pointer (`.ptr` makes it longer than 100 characters); rename it';

/** Splits the folder: blobs for pointers and large data files, everything else inline. */
export async function planFolder(files: readonly FolderFile[], thresholdBytes: number): Promise<FolderPlan> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const plan: FolderPlan = { inline: [], blobs: [], problems: [] };
  for (const file of files) {
    const data = pointedFormatOf(file.path);
    if (isPointerPath(file.path)) {
      const blob = await pointerBlob(file, byPath.get(pointedPathOf(file.path)));
      if ('problem' in blob) plan.problems.push(blob.problem);
      else plan.blobs.push(blob); // carried as the canonical bytes checked here, never read again
    } else if (data !== null && byPath.has(pointerPathOf(file.path))) {
      continue; // the real file beside a pointer: its pointer stands for it
    } else if (data !== null && file.size > thresholdBytes && !pointerNameFits(file.path)) {
      plan.problems.push(`${file.path}: ${LONG_NAME}`);
    } else if (data !== null && file.size > thresholdBytes) {
      plan.blobs.push(await largeBlob(file, data));
    } else {
      plan.inline.push(file);
    }
  }
  return plan;
}

/** How the blobs of a push went: each blob's outcome, and how many bytes the uploads sent. */
export interface EnsuredBlobs {
  outcomes: AssetOutcome[];
  sent: number;
}

async function uploadBlob(
  client: FilesClient,
  blob: AssetBlob & { local: string },
): Promise<AssetOutcome & { sent: number }> {
  try {
    const { local, sha256, bytes, ext } = blob;
    const { sent } = await uploadFile(client, { path: local, sha256, bytes, ext });
    return { blob, state: 'uploaded', sent };
  } catch (error) {
    if (!(error instanceof FilesApiError) || error.status !== 422) throw error;
    return { blob, state: 'refused', code: error.code, message: error.detail, sent: 0 };
  }
}

/** Asks which blobs are stored (one `check` batch) and uploads the missing ones that have a local copy. */
export async function ensureBlobs(client: FilesClient, blobs: readonly AssetBlob[]): Promise<EnsuredBlobs> {
  const answers = await checkBlobs(client, blobs);
  const outcomes: AssetOutcome[] = [];
  let sent = 0;
  for (const [index, blob] of blobs.entries()) {
    const answer = answers[index]!;
    if (answer.status === 'refused') {
      outcomes.push({ blob, state: 'refused', code: answer.code, message: answer.message });
    } else if (answer.status === 'present') {
      outcomes.push({ blob, state: 'present' });
    } else if (blob.local === null) {
      outcomes.push({ blob, state: 'missing' });
    } else {
      const { sent: uploaded, ...outcome } = await uploadBlob(client, { ...blob, local: blob.local });
      sent += uploaded;
      outcomes.push(outcome);
    }
  }
  return { outcomes, sent };
}

const isStored = (outcome: AssetOutcome): boolean => outcome.state === 'present' || outcome.state === 'uploaded';

/** Why a blob is not stored, as a line. */
export function outcomeLine(outcome: AssetOutcome): string {
  const { blob } = outcome;
  if (outcome.state === 'missing') {
    const why = "its pointer names a file the site's store does not hold, and there is no local copy to upload";
    return `${blob.path}: ${why}`;
  }
  return `${blob.path}: refused (${outcome.code}): ${outcome.message}`;
}

/** One file a push carries: folder-relative path and bytes. */
export interface PushedFile {
  path: string;
  bytes: Buffer;
}

/** What a push of the folder carries, and what its uploads did. */
export interface FolderPush {
  files: PushedFile[];
  outcomes: AssetOutcome[];
  /** Bytes the uploads sent. */
  sent: number;
}

async function inlineFiles(plan: FolderPlan): Promise<PushedFile[]> {
  const files: PushedFile[] = [];
  for (const file of plan.inline) files.push({ path: file.path, bytes: await readFile(file.absolute) });
  return files;
}

// The pointer of every blob: the folder's own as checked when it was planned (a pointer is exactly its canonical
// bytes), and one made in memory for each large file without one.
const blobPointers = (blobs: readonly AssetBlob[]): PushedFile[] =>
  blobs.map((blob) => ({ path: pointerPathOf(blob.path), bytes: pointerBytes(blob) }));

const byPathOrder = (a: PushedFile, b: PushedFile): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The files API, asked only when the folder has blobs: a push of small files needs no key of its own. */
export type FilesClientOf = () => FilesClient;

/**
 * The files a push of the folder carries (file-layer §8.4): every blob is stored first (uploaded when missing), then
 * pages, images and small files go inline, and pointers in place of the large files. Throws FolderPushError when a
 * pointer cannot be used or a blob cannot be stored: nothing is pushed then.
 */
export async function pushFolder(
  files: readonly FolderFile[],
  clientOf: FilesClientOf,
  thresholdBytes = ASSET_THRESHOLD_BYTES,
): Promise<FolderPush> {
  const plan = await planFolder(files, thresholdBytes);
  if (plan.problems.length > 0) throw new FolderPushError(plan.problems);
  const ensured = plan.blobs.length > 0 ? await ensureBlobs(clientOf(), plan.blobs) : { outcomes: [], sent: 0 };
  const failed = ensured.outcomes.filter((outcome) => !isStored(outcome));
  if (failed.length > 0) throw new FolderPushError(failed.map(outcomeLine));
  const pushed = [...(await inlineFiles(plan)), ...blobPointers(plan.blobs)].sort(byPathOrder);
  return { files: pushed, outcomes: ensured.outcomes, sent: ensured.sent };
}

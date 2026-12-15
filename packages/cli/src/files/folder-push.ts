// What `foliwake preview` pushes of content/ (file-layer §8.4, slice 4d), ported from the engine's
// src/files/local/folder-assets.ts (`planFolder`, `ensureBlobs`, `pushFolder`; foliwake/foliwake), which this package
// cannot import. Keep them in step.
//   - Every pointer file (`<file>.ptr`) and every data file over the threshold stands for a blob the site's store
//     must hold. A real file beside its pointer is never in the `sources.push` payload: the pointer stands for it,
//     and it is used only as the local copy to upload, when its size and SHA-256 are the pointer's
//     (CONTENT_POINTER_MISMATCH otherwise).
//   - Pages, images, small data files, companion records, narration sidecars and prepared companion files go inline.
//     When they would make the push larger than it may be, small data files go by pointer too (largest first); what
//     cannot go by pointer (pages, images, records) is refused. All of this is decided before anything is uploaded.
//   - One `check` batch asks which blobs are stored, one entry per distinct blob (SHA-256, extension and size): the
//     missing ones are uploaded from any local copy of theirs (the server decides how: one PUT, parts, spooled).
//     Only then does the push carry pointers in their place.
// The engine keeps a hash cache (§8.4); this port does not, a performance omission: its trust rules (allow-listed file
// systems, sub-second ctime, signed entries) are not mirrored, so every large or pointed file is hashed on each run.
import { open } from 'node:fs/promises';

import { isPointerPath, pointedFormatOf, pointedPathOf, pointerPathOf } from './data-paths.js';
import type { DataFormat } from './data-kinds.js';
import {
  type BlobId,
  type CheckAnswer,
  type FilesClient,
  FilesApiError,
  MAX_BATCH_OBJECTS,
  checkBlobs,
} from './files-api.js';
import { type FolderFile, fileDigest, pushablePath, unpushableLine } from './folder-scan.js';
import { ENGINE_CLI, type Pointer, pointerBytes, readPointerFor } from './pointer.js';
import { uploadFile } from './upload.js';

/** Data files above this size go by pointer in a push (the engine's ASSET_THRESHOLD_BYTES). */
export const ASSET_THRESHOLD_BYTES = 256 * 1024;
/** The raw bytes one push carries at most: their base64 stays below the engine's 700 KB (MAX_PUSH_BASE64). */
export const MAX_INLINE_BYTES = 500_000;
/** The most files one push carries (the engine's push schema). */
const MAX_PUSH_FILES = 2000;

/** A blob a push relies on. */
export interface AssetBlob extends BlobId {
  /** The data path it stands for, folder-relative. */
  path: string;
  type: string;
  /** A local copy with exactly these bytes (absolute path), or null: the pointer alone. */
  local: string | null;
  /** True: the folder holds its pointer file; false: a data file sent by pointer. */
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

/** The initial `check` failed as a server without the files API (or without `check`) fails: an older engine. */
export class FilesApiMissing extends Error {
  constructor(readonly cause: FilesApiError) {
    super(cause.message);
  }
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
    const fix = `write its pointer again with ${ENGINE_CLI}, or remove the file or its pointer`;
    return { problem: `CONTENT_POINTER_MISMATCH: ${dataPath} is not the file its pointer names; ${fix}` };
  }
  return { ...blob, local: local.absolute };
}

async function dataBlob(file: FolderFile, format: DataFormat): Promise<AssetBlob> {
  const { sha256, size } = await fileDigest(file.absolute);
  const type = format.contentType;
  return { path: file.path, sha256, bytes: size, ext: extOf(format), type, local: file.absolute, pointed: false };
}

/** Whether a data file may go by pointer: its pointer's path is one the push takes. */
const pointerFits = (file: string): boolean => pushablePath(pointerPathOf(file));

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
    } else if (data !== null && file.size > thresholdBytes && !pointerFits(file.path)) {
      plan.problems.push(unpushableLine(pointerPathOf(file.path)));
    } else if (data !== null && file.size > thresholdBytes) {
      plan.blobs.push(await dataBlob(file, data));
    } else {
      plan.inline.push(file);
    }
  }
  return plan;
}

const pointerSize = (blob: Pointer): number => pointerBytes(blob).length;

/** The size of the pointer a data file would get: its bytes do not depend on the digest's digits. */
const pointerSizeOf = (file: FolderFile, format: DataFormat): number =>
  pointerSize({ sha256: '0'.repeat(64), bytes: file.size, type: format.contentType });

/** The engine's API takes at most 1 MB per request (src/http/rpc.ts MAX_BODY_BYTES). */
const MAX_PUSH_BODY_BYTES = 1_000_000;
/** What the push's request holds besides its files: site, source, expected snapshot, the JSON around them. */
const PUSH_ENVELOPE_BYTES = 2_000;
/** The JSON around one file: `{"path":"…","data":"…"},` (a pushable path needs no escaping). */
const ENTRY_JSON_BYTES = 22;

/** The bytes one file takes in the push's JSON request: its path and its base64 data. */
const entryBytes = (file: string, size: number): number => file.length + 4 * Math.ceil(size / 3) + ENTRY_JSON_BYTES;

/** What the push would weigh: its raw file bytes (the 500 KB cap) and its JSON request (the 1 MB limit). */
interface PushWeight {
  raw: number;
  body: number;
}

function weightOf(plan: FolderPlan): PushWeight {
  const weight = { raw: 0, body: PUSH_ENVELOPE_BYTES };
  for (const file of plan.inline) addWeight(weight, file.path, file.size);
  for (const blob of plan.blobs) addWeight(weight, pointerPathOf(blob.path), pointerSize(blob));
  return weight;
}

function addWeight(weight: PushWeight, file: string, size: number, sign = 1): void {
  weight.raw += sign * size;
  weight.body += sign * entryBytes(file, size);
}

const fits = (weight: PushWeight): boolean => weight.raw <= MAX_INLINE_BYTES && weight.body <= MAX_PUSH_BODY_BYTES;

/** Inline data files that may go by pointer instead and get smaller by it, largest first. */
function promotable(plan: FolderPlan): Array<{ file: FolderFile; format: DataFormat }> {
  const found: Array<{ file: FolderFile; format: DataFormat }> = [];
  for (const file of plan.inline) {
    const format = pointedFormatOf(file.path);
    if (format === null || !pointerFits(file.path)) continue;
    if (pointerSizeOf(file, format) < file.size) found.push({ file, format });
  }
  return found.sort((a, b) => b.file.size - a.file.size);
}

function tooLarge(weight: PushWeight): string {
  const raw = `${MAX_INLINE_BYTES / 1000} KB of files`;
  const body = `${MAX_PUSH_BODY_BYTES / 1_000_000} MB of request with their paths`;
  return (
    `the files the push carries as they are come to ${weight.raw} bytes, ${weight.body} bytes as a request; one ` +
    `push takes ${raw} and ${body}. Data files already go by pointer where that makes them smaller; pages, ` +
    'images and records cannot (fewer files, or shorter paths, fit)'
  );
}

/** Sends one inline data file by pointer: hashed now, its weight replaced by its pointer's. */
async function promote(plan: FolderPlan, weight: PushWeight, file: FolderFile, format: DataFormat): Promise<void> {
  const blob = await dataBlob(file, format);
  plan.inline = plan.inline.filter((each) => each !== file);
  plan.blobs.push(blob);
  addWeight(weight, file.path, file.size, -1);
  addWeight(weight, pointerPathOf(blob.path), pointerSize(blob));
}

/**
 * Keeps the push within MAX_INLINE_BYTES of files and MAX_PUSH_BODY_BYTES of request before anything is uploaded:
 * small data files go by pointer, largest first, until it fits. A problem when it cannot (too many pages, images or
 * records, or too long paths).
 */
export async function fitInline(plan: FolderPlan): Promise<void> {
  const weight = weightOf(plan);
  for (const { file, format } of promotable(plan)) {
    if (fits(weight)) break;
    await promote(plan, weight, file, format);
  }
  if (!fits(weight)) plan.problems.push(tooLarge(weight));
  const count = plan.inline.length + plan.blobs.length;
  if (count > MAX_PUSH_FILES) plan.problems.push(`${count} files, more than one push takes (${MAX_PUSH_FILES})`);
}

/** How the blobs of a push went: each blob's outcome, and how many bytes the uploads sent. */
export interface EnsuredBlobs {
  outcomes: AssetOutcome[];
  sent: number;
}

/** The answers that say the server has no files API, or no `check` (slice 4c): an older engine. */
const NO_ROUTE_CODES = new Set(['HTTP_ERROR', 'NOT_FOUND', 'METHOD_NOT_ALLOWED']);

function isOlderEngineAnswer(error: unknown): error is FilesApiError {
  if (!(error instanceof FilesApiError)) return false;
  if ((error.status === 404 || error.status === 405) && NO_ROUTE_CODES.has(error.code)) return true;
  return error.status === 400 && error.code === 'BATCH_INVALID' && /operation/i.test(error.detail);
}

/**
 * The `check` batch. A recognisable failure of its first request (no such route, no `check` operation) is an older
 * engine; any later failure, and any other answer, is the server's own error.
 */
async function checkOrMissing(client: FilesClient, blobs: readonly BlobId[]): Promise<CheckAnswer[]> {
  const first = blobs.slice(0, MAX_BATCH_OBJECTS);
  const answers = await checkBlobs(client, first).catch((error: unknown) => {
    throw isOlderEngineAnswer(error) ? new FilesApiMissing(error) : error;
  });
  return [...answers, ...(await checkBlobs(client, blobs.slice(MAX_BATCH_OBJECTS)))];
}

/** One distinct blob: the paths that rely on it, and a local copy of its bytes when any has one. */
interface BlobGroup {
  id: AssetBlob;
  blobs: AssetBlob[];
}

const blobKey = (blob: BlobId): string => `${blob.sha256}.${blob.ext}.${blob.bytes}`;

function groupBlobs(blobs: readonly AssetBlob[]): BlobGroup[] {
  const groups = new Map<string, BlobGroup>();
  for (const blob of blobs) {
    const group = groups.get(blobKey(blob)) ?? { id: blob, blobs: [] };
    group.blobs.push(blob);
    if (group.id.local === null && blob.local !== null) group.id = blob; // any local copy uploads it
    groups.set(blobKey(blob), group);
  }
  return [...groups.values()];
}

/** A blob's outcome, and the bytes its upload sent. */
type Outcome = Omit<AssetOutcome, 'blob'> & { sent: number };

async function uploadGroup(client: FilesClient, id: AssetBlob & { local: string }): Promise<Outcome> {
  try {
    const { local, sha256, bytes, ext } = id;
    const { sent } = await uploadFile(client, { path: local, sha256, bytes, ext });
    return { state: 'uploaded', sent };
  } catch (error) {
    if (!(error instanceof FilesApiError) || error.status !== 422) throw error;
    return { state: 'refused', code: error.code, message: error.detail, sent: 0 };
  }
}

async function outcomeOf(client: FilesClient, group: BlobGroup, answer: CheckAnswer): Promise<Outcome> {
  if (answer.status === 'refused') return { state: 'refused', code: answer.code, message: answer.message, sent: 0 };
  if (answer.status === 'present') return { state: 'present', sent: 0 };
  const { local } = group.id;
  if (local === null) return { state: 'missing', sent: 0 };
  return uploadGroup(client, { ...group.id, local });
}

/**
 * Asks which blobs are stored (one `check` batch, one entry per distinct blob) and uploads the missing ones that have
 * a local copy; every path of a blob shares its outcome.
 */
export async function ensureBlobs(client: FilesClient, blobs: readonly AssetBlob[]): Promise<EnsuredBlobs> {
  const groups = groupBlobs(blobs);
  const answers = await checkOrMissing(
    client,
    groups.map((group) => group.id),
  );
  const outcomes: AssetOutcome[] = [];
  let sent = 0;
  for (const [index, group] of groups.entries()) {
    const { sent: uploaded, ...outcome } = await outcomeOf(client, group, answers[index]!);
    sent += uploaded;
    for (const blob of group.blobs) outcomes.push({ blob, ...outcome });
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

const changedWhileRead = (file: string): FolderPushError =>
  new FolderPushError([`${file}: changed since it was planned; preview again`]);

/**
 * The file's bytes as planned: a buffer of its planned size and one byte more, which tells that it grew. Each buffer
 * holds one file only, so the push retains about the bytes it carries.
 */
async function plannedRead(file: FolderFile): Promise<Buffer> {
  const handle = await open(file.absolute, 'r');
  try {
    const bytes = Buffer.alloc(file.size + 1);
    let filled = 0;
    for (;;) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, filled);
      filled += bytesRead;
      if (filled > file.size) throw changedWhileRead(file.path);
      if (bytesRead === 0) return bytes.subarray(0, filled);
    }
  } finally {
    await handle.close();
  }
}

/**
 * The inline files, each read no larger than planned: the plan kept their sum within MAX_INLINE_BYTES, so a file
 * that grew since cannot overrun the push.
 */
async function inlineFiles(plan: FolderPlan): Promise<PushedFile[]> {
  const files: PushedFile[] = [];
  for (const file of plan.inline) files.push({ path: file.path, bytes: await plannedRead(file) });
  return files;
}

// The pointer of every blob: the folder's own as checked when it was planned (a pointer is exactly its canonical
// bytes), and one made in memory for each data file sent by pointer.
const blobPointers = (blobs: readonly AssetBlob[]): PushedFile[] =>
  blobs.map((blob) => ({ path: pointerPathOf(blob.path), bytes: pointerBytes(blob) }));

const byPathOrder = (a: PushedFile, b: PushedFile): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The files API, asked only when the folder has blobs: a push of small files needs no key of its own. */
export type FilesClientOf = () => FilesClient;

/** Every path the push carries: inline files and the pointer of every blob. */
const outgoingPaths = (plan: FolderPlan): string[] => [
  ...plan.inline.map((file) => file.path),
  ...plan.blobs.map((blob) => pointerPathOf(blob.path)),
];

/** Paths the push would carry twice once case is ignored (the engine's push schema refuses them). */
function sameNameLines(plan: FolderPlan): string[] {
  const seen = new Map<string, string>();
  const lines: string[] = [];
  for (const file of outgoingPaths(plan)) {
    const earlier = seen.get(file.toLowerCase());
    if (earlier !== undefined)
      lines.push(`${earlier} and ${file}: the push takes no two paths that differ in case only`);
    else seen.set(file.toLowerCase(), file);
  }
  return lines;
}

/** The plan of a push, refused whole before any upload when anything in it cannot be carried. */
async function plannedPush(files: readonly FolderFile[], problems: readonly string[], thresholdBytes: number) {
  const plan = await planFolder(files, thresholdBytes);
  plan.problems.unshift(...problems);
  if (plan.problems.length === 0) await fitInline(plan);
  if (plan.problems.length === 0) plan.problems.push(...sameNameLines(plan));
  if (plan.problems.length > 0) throw new FolderPushError(plan.problems);
  return plan;
}

/**
 * The files a push of the folder carries (file-layer §8.4): planned and bounded first, then every blob is stored
 * (uploaded when missing), then pages, images and small files go inline and pointers in place of the blobs. Throws
 * FolderPushError when something cannot be carried or stored: nothing is pushed then (blobs uploaded before a later
 * blob was refused stay stored; the next preview finds them present).
 */
export async function pushFolder(
  scan: { files: readonly FolderFile[]; problems: readonly string[] },
  clientOf: FilesClientOf,
  thresholdBytes = ASSET_THRESHOLD_BYTES,
): Promise<FolderPush> {
  const plan = await plannedPush(scan.files, scan.problems, thresholdBytes);
  const ensured = plan.blobs.length > 0 ? await ensureBlobs(clientOf(), plan.blobs) : { outcomes: [], sent: 0 };
  const failed = ensured.outcomes.filter((outcome) => !isStored(outcome));
  if (failed.length > 0) throw new FolderPushError(failed.map(outcomeLine));
  const pushed = [...(await inlineFiles(plan)), ...blobPointers(plan.blobs)].sort(byPathOrder);
  return { files: pushed, outcomes: ensured.outcomes, sent: ensured.sent };
}

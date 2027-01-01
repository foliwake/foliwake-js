// What `foliwake preview` pushes of content/ (file-layer §8.4, slice 4d), ported from the engine's
// src/files/local/folder-assets.ts (`pushFolder`; foliwake/foliwake), which this package cannot import. Keep them in
// step. The split of the folder is folder-plan.ts, the uploads are ensure-blobs.ts.
//   - Every pointer file (`<file>.ptr`) and every data file over the threshold stands for a blob the site's store
//     must hold. A real file beside its pointer is never in the `sources.push` payload: the pointer stands for it,
//     and it is used only as the local copy to upload, when its size and SHA-256 are the pointer's
//     (CONTENT_POINTER_MISMATCH otherwise).
//   - Pages, images, small data files, companion records, narration sidecars and prepared companion files go inline,
//     and so do the tables the site's collections read, whatever their size (the engine reads them whole).
//     When they would make the push larger than it may be, small data files go by pointer too (largest first); what
//     cannot go by pointer (pages, images, records) is refused. All of this is decided before anything is uploaded.
//   - One `check` batch asks which blobs are stored, one entry per distinct blob (SHA-256, extension and size): the
//     missing ones are uploaded from any local copy of theirs (the server decides how: one PUT, parts, spooled).
//     Only then does the push carry pointers in their place.
// A preview does not use the hash cache of `asset push` (local/hash-cache.ts): every large or pointed file is hashed on
// each run.
import { open } from 'node:fs/promises';

import { pointedFormatOf, pointerPathOf } from './data-paths.js';
import type { DataFormat } from './data-kinds.js';
import { type AssetBlob, type AssetOutcome, ensureBlobs, isStored, outcomeLine } from './ensure-blobs.js';
import { fileProblem } from './file-end.js';
import type { FilesClient } from './files-http.js';
import { ASSET_THRESHOLD_BYTES, type FolderPlan, dataBlob, planFolder, pointerFits } from './folder-plan.js';
import type { FolderFile } from './folder-scan.js';
import { isCheckedHere, requireSoundBytes } from './local-check.js';
import { type Pointer, pointerBytes } from './pointer.js';
import { COMMAND } from '../settings.js';

/** The raw bytes one push carries at most: their base64 stays below the engine's 700 KB (MAX_PUSH_BASE64). */
export const MAX_INLINE_BYTES = 500_000;
/** The most files one push carries (the engine's push schema). */
const MAX_PUSH_FILES = 2000;

/** The pushed files of a folder that a push could not carry: the problems, one per line. */
export class FolderPushError extends Error {
  constructor(readonly problems: string[]) {
    super(`The folder cannot be pushed:\n${problems.map((line) => `  ${line}`).join('\n')}`);
  }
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

/** Inline data files that may go by pointer instead and get smaller by it, largest first; never a table. */
function promotable(plan: FolderPlan, tables: ReadonlySet<string>): Array<{ file: FolderFile; format: DataFormat }> {
  const found: Array<{ file: FolderFile; format: DataFormat }> = [];
  for (const file of plan.inline) {
    const format = pointedFormatOf(file.path);
    if (format === null || tables.has(file.path) || !pointerFits(file.path)) continue;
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
    'images, records, redirect tables and the tables of collections cannot go by pointer'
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
 * small data files go by pointer, largest first, until it fits; the tables of collections never do. A problem when it
 * cannot (too many pages, images, records or tables, or too long paths).
 */
export async function fitInline(plan: FolderPlan, tables: readonly string[] = []): Promise<void> {
  const weight = weightOf(plan);
  for (const { file, format } of promotable(plan, new Set(tables))) {
    if (fits(weight)) break;
    await promote(plan, weight, file, format);
  }
  if (!fits(weight)) {
    plan.problems.push(tooLarge(weight));
    const paths = new Set(tables);
    const csv = plan.inline.find((file) => paths.has(file.path) && /\.csv$/i.test(file.path));
    if (csv) {
      plan.problems.push(
        `${csv.path} must fit with the other inline files in 500,000 bytes. For a large redirect table, ` +
          'use a synced folder or Google Sheets. Each push replaces the entire folder. For 100,000 rows, ' +
          'use a synced CSV or four tabs of 25,000 rows. List the inputs under redirects.from in site.yaml, ' +
          `release the setting, sync the source and run ${COMMAND} preview --redirects. No files were uploaded.`,
      );
    }
  }
  const count = plan.inline.length + plan.blobs.length;
  if (count > MAX_PUSH_FILES) plan.problems.push(`${count} files, more than one push takes (${MAX_PUSH_FILES})`);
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
async function inlineFiles(plan: FolderPlan, checked: CheckedBytes): Promise<PushedFile[]> {
  const files: PushedFile[] = [];
  for (const file of plan.inline) {
    files.push({ path: file.path, bytes: checked.get(file.path) ?? (await plannedRead(file)) });
  }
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

/** The folder to push: its files, the problems of its scan, and the tables of collections in it (always inline). */
export interface PushScan {
  files: readonly FolderFile[];
  problems: readonly string[];
  tables?: readonly string[];
}

/** The inline files that this computer checks, by their path: the bytes that were checked are those that are sent. */
type CheckedBytes = ReadonlyMap<string, Buffer>;

/** Reads and checks these files, and names the broken ones: no upload checks what a push carries as it is. */
async function checkInline(plan: FolderPlan): Promise<CheckedBytes> {
  const checked = new Map<string, Buffer>();
  for (const file of plan.inline) {
    const ext = pointedFormatOf(file.path)?.ext.slice(1);
    if (ext === undefined || !isCheckedHere(ext)) continue;
    const bytes = await plannedRead(file);
    checked.set(file.path, bytes);
    await requireSoundBytes(bytes, ext).catch((error: unknown) => {
      plan.problems.push(fileProblem(file.path, error));
    });
  }
  return checked;
}

/** The plan of a push, refused whole before any upload when anything in it cannot be carried. */
async function plannedPush(scan: PushScan, thresholdBytes: number) {
  const tables = scan.tables ?? [];
  const plan = await planFolder(scan.files, thresholdBytes, { tables });
  plan.problems.unshift(...scan.problems);
  if (plan.problems.length === 0) await fitInline(plan, tables);
  if (plan.problems.length === 0) plan.problems.push(...sameNameLines(plan));
  const checked: CheckedBytes = plan.problems.length === 0 ? await checkInline(plan) : new Map();
  if (plan.problems.length > 0) throw new FolderPushError(plan.problems);
  return { plan, checked };
}

/**
 * The files a push of the folder carries (file-layer §8.4): planned and bounded first, then every blob is stored
 * (uploaded when missing), then pages, images and small files go inline and pointers in place of the blobs. Throws
 * FolderPushError when something cannot be carried or stored: nothing is pushed then (blobs uploaded before a later
 * blob was refused stay stored; the next preview finds them present).
 */
export async function pushFolder(
  scan: PushScan,
  clientOf: FilesClientOf,
  thresholdBytes = ASSET_THRESHOLD_BYTES,
): Promise<FolderPush> {
  const { plan, checked } = await plannedPush(scan, thresholdBytes);
  const ensured = plan.blobs.length > 0 ? await ensureBlobs(clientOf(), plan.blobs) : { outcomes: [], sent: 0 };
  const failed = ensured.outcomes.filter((outcome) => !isStored(outcome));
  if (failed.length > 0) throw new FolderPushError(failed.map(outcomeLine));
  const pushed = [...(await inlineFiles(plan, checked)), ...blobPointers(plan.blobs)].sort(byPathOrder);
  return { files: pushed, outcomes: ensured.outcomes, sent: ensured.sent };
}

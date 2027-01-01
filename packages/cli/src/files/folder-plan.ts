// A content folder split into what a push carries as it is and the files that stand behind a pointer (file-layer
// §8.4; the tables of collections always as they are), for `foliwake preview` (folder-push.ts) and `foliwake asset
// push` (asset-push.ts). Ported from the engine's src/files/local/folder-assets.ts (`planFolder`, foliwake/foliwake),
// which this package cannot import. Keep them in step.
import { isPointerPath, pointedFormatOf, pointedPathOf, pointerPathOf } from './data-paths.js';
import type { DataFormat } from './data-kinds.js';
import type { AssetBlob } from './ensure-blobs.js';
import { fileProblem } from './file-end.js';
import { type FolderFile, pushablePath, unpushableLine } from './folder-scan.js';
import { HeldFile } from './held-file.js';
import { isCheckedHere, requireSound } from './local-check.js';
import { readPointerFor } from './pointer.js';
import { COMMAND } from '../settings.js';

/** Data files above this size go by pointer (the engine's ASSET_THRESHOLD_BYTES). */
export const ASSET_THRESHOLD_BYTES = 256 * 1024;

/** Gives the SHA-256 and size of a file, read now or known from a cache. */
export type FileHash = (file: HeldFile) => Promise<{ sha256: string; size: number }>;

const readNow: FileHash = (file) => file.digest();

/** A file bound to the state in which it has this SHA-256, wherever that is known from. */
async function hashedFile({ absolute }: FolderFile, hash: FileHash) {
  const held = await HeldFile.at(absolute);
  const { sha256, size } = await hash(held);
  await held.requireSame();
  return { held, sha256, size };
}

/** The folder split into what a push carries as it is and the blobs it relies on, and what cannot be used. */
export interface FolderPlan {
  inline: FolderFile[];
  blobs: AssetBlob[];
  problems: string[];
}

const extOf = (format: { ext: string }): string => format.ext.slice(1);

async function pointerBlob(
  file: FolderFile,
  local: FolderFile | undefined,
  hash: FileHash,
): Promise<AssetBlob | { problem: string }> {
  const dataPath = pointedPathOf(file.path);
  const read = await readPointerFor(file.absolute, dataPath, file.path);
  if (!read.ok) return { problem: `${file.path}: ${read.code}: ${read.message} ${read.fix}` };
  const { pointer, format } = read;
  const blob = { path: dataPath, ...pointer, ext: extOf(format), pointed: true };
  if (local === undefined) return { ...blob, local: null };
  const hashed = await hashedFile(local, hash);
  if (hashed.sha256 !== pointer.sha256 || hashed.size !== pointer.bytes) {
    const fix = `write its pointer again with \`${COMMAND} asset add\`, or remove the file or its pointer`;
    return { problem: `CONTENT_POINTER_MISMATCH: ${dataPath} is not the file its pointer names; ${fix}` };
  }
  return { ...blob, local: hashed.held };
}

/** Refuses a data file that is known here to be broken, before all of it is read. */
async function requireSoundFile({ absolute, path }: FolderFile, format: DataFormat): Promise<void> {
  const ext = extOf(format);
  if (isCheckedHere(ext)) await requireSound({ held: await HeldFile.at(absolute, path), ext });
}

/** The blob of a data file without a pointer, hashed now. */
export async function dataBlob(file: FolderFile, format: DataFormat, hash: FileHash = readNow): Promise<AssetBlob> {
  await requireSoundFile(file, format);
  const { held, sha256, size } = await hashedFile(file, hash);
  const type = format.contentType;
  return { path: file.path, sha256, bytes: size, ext: extOf(format), type, local: held, pointed: false };
}

/** Whether a data file may go by pointer: its pointer's path is one the push takes. */
export const pointerFits = (file: string): boolean => pushablePath(pointerPathOf(file));

const pushProblem = (file: string): string | null => (pointerFits(file) ? null : unpushableLine(pointerPathOf(file)));

/** How a command plans a folder; the defaults are those of a push. */
export interface PlanRules {
  /** The SHA-256 and size of a file; default: the file is read. */
  hash?: FileHash;
  /** Why a large data file cannot go by pointer under its name, or null. */
  nameProblem?: (file: string) => string | null;
  /**
   * Folder-relative paths of the tables the site's collections read from this folder (collection-tables.ts). A table
   * is read whole by the engine and never served, so it always goes inline: never as a blob or a pointer.
   */
  tables?: readonly string[];
}

/** A pointer that stands for a table: the engine refuses it. */
const tablePointerLine = (file: string): string =>
  `${file}: a table a collection reads cannot be a pointer. The same applies to redirects. ` +
  'Keep the file itself and remove the pointer.';

/** Splits the folder: blobs for pointers and large data files, everything else inline. */
export async function planFolder(
  files: readonly FolderFile[],
  thresholdBytes: number,
  { hash = readNow, nameProblem = pushProblem, tables = [] }: PlanRules = {},
): Promise<FolderPlan> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const isTable = new Set(tables);
  const plan: FolderPlan = { inline: [], blobs: [], problems: [] };
  const place = async (file: FolderFile): Promise<void> => {
    const data = pointedFormatOf(file.path);
    if (isTable.has(file.path)) {
      plan.inline.push(file); // a collection's input: whole, in the push
    } else if (isPointerPath(file.path) && isTable.has(pointedPathOf(file.path))) {
      plan.problems.push(tablePointerLine(file.path));
    } else if (isPointerPath(file.path)) {
      const blob = await pointerBlob(file, byPath.get(pointedPathOf(file.path)), hash);
      if ('problem' in blob) plan.problems.push(blob.problem);
      else plan.blobs.push(blob); // carried as the canonical bytes checked here, never read again
    } else if (data !== null && byPath.has(pointerPathOf(file.path))) {
      return; // the real file beside a pointer: its pointer stands for it
    } else if (data !== null && file.size > thresholdBytes) {
      const problem = nameProblem(file.path);
      if (problem === null) plan.blobs.push(await dataBlob(file, data, hash));
      else plan.problems.push(problem);
    } else {
      plan.inline.push(file);
    }
  };
  for (const file of files) {
    await place(file).catch((error: unknown) => plan.problems.push(fileProblem(file.path, error)));
  }
  return plan;
}

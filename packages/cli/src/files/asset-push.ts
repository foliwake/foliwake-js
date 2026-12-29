// `foliwake asset push` (file-layer §6.3, §8.4): stores every large data file of a folder and every file its pointers
// name, then writes a pointer beside each large file. Ported from the engine's src/files/local/folder-assets.ts
// (`pushAssets`, foliwake/foliwake), which this package cannot import. Keep them in step.
import path from 'node:path';

import { installPointer } from './assets.js';
import { laterKindOf, pointerPathOf } from './data-paths.js';
import { type AssetBlob, type AssetOutcome, ensureBlobs, isStored } from './ensure-blobs.js';
import { fileProblem } from './file-end.js';
import type { FilesClient } from './files-http.js';
import { ASSET_THRESHOLD_BYTES, planFolder } from './folder-plan.js';
import type { FolderFile } from './folder-scan.js';
import type { HeldFile } from './held-file.js';
import { folderFiles } from './local/folder.js';
import type { HashCache } from './local/hash-cache.js';
import { hasLineBreak, ignoreInGit } from './local/pointer-files.js';
import { pointerFolderProblems } from './pointer-folders.js';
import { type LeftOut, filesNotTaken } from './site-kinds.js';

export interface PushOptions {
  cache: HashCache;
  /** Data files above this size go by pointer; default ASSET_THRESHOLD_BYTES. */
  thresholdBytes?: number | undefined;
}

/** What `asset push` did. */
export interface AssetPush {
  outcomes: AssetOutcome[];
  problems: string[];
  /** Large files of kinds that the site does not take, and that not every engine has: they stay as they are. */
  leftOut: LeftOut[];
  /** Pointer files written beside large files. */
  written: string[];
  sent: number;
  /** Bytes read again, whole, right before a pointer file was written (never from the hash cache). */
  reread: number;
  /** The files whose turn did not come, when a failure ended the command. */
  notTried?: string[];
}

export const emptyPush = (): AssetPush => ({
  outcomes: [],
  problems: [],
  leftOut: [],
  written: [],
  sent: 0,
  reread: 0,
});

const nameProblem = (file: string): string | null =>
  hasLineBreak(file) ? `${JSON.stringify(file)}: rename the file; its name has a line break` : null;

type LocalBlob = AssetBlob & { local: HeldFile };

// A durable pointer is written only from bytes read now, never from a cached digest (local/hash-cache.ts): a file that
// is not the stored blob any more gets no pointer and no ignore rule. The file is ignored in git before its pointer is
// installed.
async function pointTo(blob: LocalBlob, push: AssetPush): Promise<void> {
  const now = await blob.local.digest();
  push.reread += now.size;
  if (now.sha256 !== blob.sha256 || now.size !== blob.bytes) {
    push.problems.push(`${blob.path}: changed since it was hashed; no pointer written, run \`asset push\` again`);
    return;
  }
  const { sha256, bytes, type } = blob;
  push.written.push((await installPointer(blob.local.place, { sha256, bytes, type })).pointer);
}

/** The large files of later kinds without a pointer: a pointer says that somebody wants the file in the store. */
function laterFiles(files: readonly FolderFile[], thresholdBytes: number): FolderFile[] {
  const paths = new Set(files.map((file) => file.path));
  const isLater = ({ path: file, size }: FolderFile) => size > thresholdBytes && laterKindOf(file) !== null;
  return files.filter((file) => isLater(file) && !paths.has(pointerPathOf(file.path)));
}

const hasLocalCopy = (blob: AssetBlob): blob is LocalBlob => blob.local !== null;

/**
 * Stores every blob of the folder (large files and pointers with a local copy), then writes a pointer beside each
 * large file whose blob is stored (read again first), and ignores every stored file with a local copy in git, also one
 * whose pointer an earlier, interrupted push wrote. A pointer is never written for a blob the server did not say is
 * stored. `push` is filled as the work goes, so it is true also when this throws.
 */
export async function pushAssets(
  client: FilesClient,
  root: string,
  options: PushOptions,
  push: AssetPush = emptyPush(),
): Promise<AssetPush> {
  const { cache, thresholdBytes = ASSET_THRESHOLD_BYTES } = options;
  const hash = ({ place }: HeldFile) => {
    client.onTransfer?.({ state: 'reading', file: path.relative(root, place) });
    return cache.hash(place);
  };
  const files = await folderFiles(root);
  push.leftOut = await filesNotTaken(client, laterFiles(files, thresholdBytes));
  const isLeftOut = new Set(push.leftOut.flatMap((each) => each.files));
  const sent = files.filter((file) => !isLeftOut.has(file.path));
  const plan = await planFolder(sent, thresholdBytes, { hash, nameProblem });
  push.problems.push(...plan.problems, ...(await pointerFolderProblems(root)));
  await ensureBlobs(client, plan.blobs, push);
  for (const { blob } of push.outcomes.filter(isStored)) {
    if (!hasLocalCopy(blob)) continue;
    // On every push a pointed file is ignored again: an interrupted one is repaired.
    const noted = blob.pointed ? ignoreInGit(blob.local.place) : pointTo(blob, push);
    await noted.catch((error: unknown) => push.problems.push(fileProblem(blob.path, error)));
  }
  return push;
}

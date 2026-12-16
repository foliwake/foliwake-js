// `foliwake asset push` (file-layer §6.3, §8.4): stores every large data file of a folder and every file its pointers
// name, then writes a pointer beside each large file. Ported from the engine's src/files/local/folder-assets.ts
// (`pushAssets`, foliwake/foliwake), which this package cannot import. Keep them in step.
import path from 'node:path';

import { type AssetBlob, type AssetOutcome, ensureBlobs, isStored } from './ensure-blobs.js';
import { fileProblem } from './file-end.js';
import type { FilesClient } from './files-http.js';
import { ASSET_THRESHOLD_BYTES, planFolder } from './folder-plan.js';
import { fileDigest } from './folder-scan.js';
import { folderFiles } from './local/folder.js';
import type { HashCache } from './local/hash-cache.js';
import { hasLineBreak, ignoreInGit, writePointerFile } from './local/pointer-files.js';
import { pointerFolderProblems } from './pointer-folders.js';

export interface PushOptions {
  cache: HashCache;
  /** Data files above this size go by pointer; default ASSET_THRESHOLD_BYTES. */
  thresholdBytes?: number | undefined;
}

/** What `asset push` did. */
export interface AssetPush {
  outcomes: AssetOutcome[];
  problems: string[];
  /** Pointer files written beside large files. */
  written: string[];
  sent: number;
  /** Bytes read again, whole, right before a pointer file was written (never from the hash cache). */
  reread: number;
}

const nameProblem = (file: string): string | null =>
  hasLineBreak(file) ? `${JSON.stringify(file)}: rename the file; its name has a line break` : null;

type LocalBlob = AssetBlob & { local: string };

// A durable pointer is written only from bytes read now, never from a cached digest (local/hash-cache.ts): a file that
// is not the stored blob any more gets no pointer and no ignore rule. The file is ignored in git before its pointer is
// installed.
async function installPointer(blob: LocalBlob, push: AssetPush): Promise<void> {
  const now = await fileDigest(blob.local);
  push.reread += now.size;
  if (now.sha256 !== blob.sha256 || now.size !== blob.bytes) {
    push.problems.push(`${blob.path}: changed since it was hashed; no pointer written, run \`asset push\` again`);
    return;
  }
  await ignoreInGit(blob.local);
  push.written.push(await writePointerFile(blob.local, blob));
}

const hasLocalCopy = (blob: AssetBlob): blob is LocalBlob => blob.local !== null;

/**
 * Stores every blob of the folder (large files and pointers with a local copy), then writes a pointer beside each
 * large file whose blob is stored (read again first), and ignores every stored file with a local copy in git, also one
 * whose pointer an earlier, interrupted push wrote. A pointer is never written for a blob the server did not say is
 * stored.
 */
export async function pushAssets(client: FilesClient, root: string, options: PushOptions): Promise<AssetPush> {
  const { cache, thresholdBytes = ASSET_THRESHOLD_BYTES } = options;
  const hash = (file: string) => {
    client.onTransfer?.({ state: 'reading', file: path.relative(root, file) });
    return cache.hash(file);
  };
  const plan = await planFolder(await folderFiles(root), thresholdBytes, { hash, nameProblem });
  const problems = [...plan.problems, ...(await pointerFolderProblems(root))];
  const { outcomes, sent } = await ensureBlobs(client, plan.blobs);
  const push: AssetPush = { outcomes, problems, written: [], sent, reread: 0 };
  for (const { blob } of outcomes.filter(isStored)) {
    if (!hasLocalCopy(blob)) continue;
    // On every push a pointed file is ignored again: an interrupted one is repaired.
    const noted = blob.pointed ? ignoreInGit(blob.local) : installPointer(blob, push);
    await noted.catch((error: unknown) => push.problems.push(fileProblem(blob.path, error)));
  }
  return push;
}

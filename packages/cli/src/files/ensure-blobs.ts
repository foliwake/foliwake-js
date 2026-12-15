// The files a folder relies on and the site's store must hold (file-layer §8.4): asked about in one `check` batch, the
// missing ones uploaded from a local copy. `foliwake preview` (folder-push.ts) and `foliwake asset push`
// (asset-push.ts) share it. Ported from the engine's src/files/local/folder-assets.ts (`ensureBlobs`,
// foliwake/foliwake), which this package cannot import. Keep them in step.
import { type Pending, NOT_VERIFIED, WAIT_OVER, awaitAcceptance } from './acceptance.js';
import { type BlobId, type CheckAnswer, MAX_BATCH_OBJECTS, checkBlobs } from './files-api.js';
import { type FilesClient, FilesApiError, maxWaitOf } from './files-http.js';
import { uploadFile } from './upload.js';
import { Wait } from './wait.js';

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

/**
 * Where a blob ended: stored before, uploaded now, missing with no local copy, stored without a passed check of the
 * whole file (`verifying`: the server checks it now), or refused by the server.
 */
export interface AssetOutcome {
  blob: AssetBlob;
  state: 'present' | 'uploaded' | 'missing' | 'verifying' | 'unverified' | 'refused';
  code?: string;
  message?: string;
}

/** The initial `check` failed as a server without the files API (or without `check`) fails: an older engine. */
export class FilesApiMissing extends Error {
  constructor(readonly cause: FilesApiError) {
    super(cause.message);
  }
}

/** How the blobs of a push went: each blob's outcome, and how many bytes the uploads sent. */
export interface EnsuredBlobs {
  outcomes: AssetOutcome[];
  sent: number;
}

/** The answers that say the server has no files API, or no `check` (slice 4c): an older engine. */
const NO_ROUTE_CODES = new Set(['HTTP_ERROR', 'NOT_FOUND', 'METHOD_NOT_ALLOWED']);

export function isOlderEngineAnswer(error: unknown): error is FilesApiError {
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

/** What became of one blob where the server said no about it; another failure is the failure of the command. */
function refusedOutcome(error: unknown): Outcome {
  if (!(error instanceof FilesApiError)) throw error;
  const said = { code: error.code, message: error.detail, sent: 0 };
  if (error.code === NOT_VERIFIED) return { state: 'unverified', ...said };
  if (error.code === WAIT_OVER) return { state: 'verifying', ...said };
  if (error.status === 422) return { state: 'refused', ...said };
  throw error;
}

async function uploadGroup(client: FilesClient, id: AssetBlob & { local: string }): Promise<Outcome> {
  const { local, sha256, bytes, ext } = id;
  const { sent } = await uploadFile(client, { path: local, sha256, bytes, ext });
  return { state: 'uploaded', sent };
}

/** A stored file without a copy here: waits for the end of its check by asking only; no upload is begun. */
async function awaitGroup(client: FilesClient, id: AssetBlob, first: Pending): Promise<Outcome> {
  const wait = new Wait(maxWaitOf(client));
  const { status } = await awaitAcceptance({ client, wait, start: null }, { ...id, label: id.path }, first);
  return { state: status, sent: 0 };
}

async function settle(client: FilesClient, { id }: BlobGroup, answer: CheckAnswer): Promise<Outcome> {
  if (answer.status === 'refused') return { state: 'refused', code: answer.code, message: answer.message, sent: 0 };
  if (answer.status === 'present') return { state: 'present', sent: 0 };
  const { local } = id;
  if (local !== null) return uploadGroup(client, { ...id, local });
  return answer.status === 'missing' ? { state: 'missing', sent: 0 } : awaitGroup(client, id, answer as Pending);
}

const outcomeOf = (client: FilesClient, group: BlobGroup, answer: CheckAnswer): Promise<Outcome> =>
  settle(client, group, answer).catch(refusedOutcome);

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

export const isStored = (outcome: AssetOutcome): boolean => outcome.state === 'present' || outcome.state === 'uploaded';

/** Why a blob is not stored, as a line. */
export function outcomeLine(outcome: AssetOutcome): string {
  const { blob } = outcome;
  if (outcome.state === 'missing') {
    const why = "its pointer names a file the site's store does not hold, and there is no local copy to upload";
    return `${blob.path}: ${why}`;
  }
  if (outcome.state === 'verifying') return `${blob.path}: ${outcome.message}`;
  if (outcome.state === 'unverified') return `${blob.path}: ${outcome.message}`;
  return `${blob.path}: refused (${outcome.code}): ${outcome.message}`;
}

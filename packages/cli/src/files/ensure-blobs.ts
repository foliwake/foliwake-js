// The files a folder relies on and the site's store must hold (file-layer §8.4): asked about in one `check` batch, the
// missing ones uploaded from a local copy. `foliwake preview` (folder-push.ts) and `foliwake asset push`
// (asset-push.ts) share it. Ported from the engine's src/files/local/folder-assets.ts (`ensureBlobs`,
// foliwake/foliwake), which this package cannot import. Keep them in step.
import type { Pending } from './acceptance.js';
import { endsCommand, isNotAccepted, isRefusal, isWithoutVerdict } from './file-end.js';
import { type BlobId, type CheckAnswer, MAX_BATCH_OBJECTS, checkBlobs } from './files-api.js';
import { type FilesClient, FilesApiError } from './files-http.js';
import type { HeldFile } from './held-file.js';
import { type Tally, awaitStored, uploadFile } from './upload.js';

/** A blob a push relies on. */
export interface AssetBlob extends BlobId {
  /** The data path it stands for, folder-relative. */
  path: string;
  type: string;
  /** A local copy, bound to the state in which it had exactly these bytes, or null: the pointer alone. */
  local: HeldFile | null;
  /** True: the folder holds its pointer file; false: a data file sent by pointer. */
  pointed: boolean;
}

/**
 * Where a blob ended: stored before, uploaded now, missing with no local copy, not accepted by the server
 * (`unverified`: its check did not end, or ended without a verdict), refused by it, or not stored for another reason of
 * its own (`failed`: its upload session came to nothing, or the local copy changed or cannot be read).
 */
export interface AssetOutcome {
  blob: AssetBlob;
  state: 'present' | 'uploaded' | 'missing' | 'unverified' | 'refused' | 'failed';
  code?: string;
  message?: string;
  /** The bytes sent of a file that is not stored or not accepted, where there were any. */
  sent?: number;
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
  /** The files after the one whose failure ended the command. */
  notTried?: string[];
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

/** What became of one blob. */
type Outcome = Omit<AssetOutcome, 'blob'>;

function stateOf(error: FilesApiError): AssetOutcome['state'] {
  if (isRefusal(error)) return 'refused';
  return isNotAccepted(error) ? 'unverified' : 'failed';
}

/** The outcome of a blob whose upload or check failed. */
function failedOutcome(error: unknown, { sent }: Tally): Outcome {
  const told = sent > 0 ? { sent } : {};
  if (!(error instanceof FilesApiError)) return { state: 'failed', message: (error as Error).message, ...told };
  return { state: stateOf(error), code: error.code, message: error.detail, ...told };
}

/** A running check is waited for and nothing is begun; any other answer lets the upload ask for itself. */
async function uploadGroup(
  client: FilesClient,
  id: AssetBlob & { local: HeldFile },
  answer: CheckAnswer,
  tally: Tally,
) {
  const { local, sha256, bytes, ext } = id;
  const first = answer.status === 'verifying' ? answer : null;
  await uploadFile(client, { path: local.place, held: local, sha256, bytes, ext }, { tally, first });
  return { state: tally.sent > 0 ? ('uploaded' as const) : ('present' as const) };
}

/** A stored file that the server has not accepted needs no copy here: its check is waited for. */
async function awaitGroup(client: FilesClient, id: AssetBlob, first: Pending): Promise<Outcome> {
  const { status } = await awaitStored(client, id, first);
  return { state: status };
}

async function settle(client: FilesClient, id: AssetBlob, answer: CheckAnswer, tally: Tally): Promise<Outcome> {
  if (answer.status === 'refused') return { state: 'refused', code: answer.code, message: answer.message };
  if (answer.status === 'present') {
    await id.local?.confirm(id.sha256); // what is stored is named only while the file here still is that one
    return { state: 'present' };
  }
  if (answer.status === 'unverified' && isWithoutVerdict(answer.code)) {
    return { state: 'unverified', code: answer.code!, message: answer.message ?? '' };
  }
  const { local } = id;
  if (local !== null) return uploadGroup(client, { ...id, local }, answer, tally);
  return answer.status === 'missing' ? { state: 'missing' } : awaitGroup(client, id, answer as Pending);
}

/** The outcome of one path. Its own copy must still be the file that is stored, also when another copy was sent. */
async function outcomeOfPath(blob: AssetBlob, sent: AssetBlob, outcome: Outcome): Promise<AssetOutcome> {
  if (blob === sent || blob.local === null || !isStored({ blob, ...outcome })) return { blob, ...outcome };
  try {
    await blob.local.confirm(blob.sha256);
    return { blob, ...outcome };
  } catch (error) {
    return { blob, ...failedOutcome(error, { sent: 0 }) };
  }
}

/**
 * Asks which blobs are stored (one `check` batch, one entry per distinct blob) and uploads the missing ones that have
 * a local copy; every path of a blob shares its outcome. `ensured` is filled as the work goes: when a failure that is
 * not the blob's own ends it, what was done before is there.
 */
export async function ensureBlobs(
  client: FilesClient,
  blobs: readonly AssetBlob[],
  ensured: EnsuredBlobs = { outcomes: [], sent: 0 },
): Promise<EnsuredBlobs> {
  const groups = groupBlobs(blobs);
  const answers = await checkOrMissing(
    client,
    groups.map((group) => group.id),
  );
  for (const [index, group] of groups.entries()) {
    const tally: Tally = { sent: 0 };
    const settled = settle(client, group.id, answers[index]!, tally).then((outcome) => ({ outcome, end: null }));
    const { outcome, end } = await settled.catch((error: unknown) => ({
      outcome: failedOutcome(error, tally),
      end: endsCommand(error) ? { error } : null,
    }));
    ensured.sent += tally.sent;
    for (const blob of group.blobs) ensured.outcomes.push(await outcomeOfPath(blob, group.id, outcome));
    if (end === null) continue;
    ensured.notTried = groups.slice(index + 1).flatMap((left) => left.blobs.map((blob) => blob.path));
    throw end.error;
  }
  return ensured;
}

export const isStored = (outcome: AssetOutcome): boolean => outcome.state === 'present' || outcome.state === 'uploaded';

const WHY = { unverified: 'not accepted', refused: 'refused', failed: 'not stored' };

/** Why a blob is not stored, as a line. */
export function outcomeLine({ blob, state, code, message, sent }: AssetOutcome): string {
  if (state === 'missing' || state === 'present' || state === 'uploaded') {
    const why = "its pointer names a file the site's store does not hold, and there is no local copy to upload";
    return `${blob.path}: ${why}`;
  }
  const said = code === undefined ? '' : ` (${code})`;
  const bytes = sent === undefined ? '' : ` (${sent} bytes sent)`;
  return `${blob.path}: ${WHY[state]}${said}: ${message}${bytes}`;
}

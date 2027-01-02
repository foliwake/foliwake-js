// How far a failure reaches: an error of the files API or of this computer that says something about one file ends the
// work on that file only; a server that cannot be used ends the command. `asset add`, `push`, `fetch` and `preview` go
// on with their other files after the first kind. The codes are those of the engine's files API.
import { failureBehind } from '../media/requests.js';
import { CoreFailure } from '../remote/core-failure.js';
import { FilesApiError } from './files-http.js';

/** The server's code of a check that ended without a verdict: out of time, a failed read, a thread that ended. */
export const UNFINISHED = 'CHECK_UNFINISHED';
/** A check that gave no verdict: the server was busy, it ran out of time or failed, or this client waited too long. */
const NO_VERDICT = /^FILE_CHECK_/;

/**
 * What refuses the bytes or the kind of a file. A session that another request ended, or that was completed before its
 * check refused the file, repeats the code with the status of a session (409, 410).
 */
const REFUSALS = new Set([
  'FILE_STORED_DIFFERENT',
  'FILE_KIND_NOT_ALLOWED',
  'FILE_FORMAT_UNKNOWN',
  'FILE_ORIGINAL_ANIMATED',
  'FILES_NOT_ENABLED',
  'UPLOAD_HASH_MISMATCH',
  'UPLOAD_SIZE_MISMATCH',
]);

const isRefusalCode = (code: string): boolean => code.startsWith('CONTENT_') || REFUSALS.has(code);

/** The server's own disk has no room for the file now: nothing is said against the file, and a smaller one may fit. */
export const NO_ROOM = 'FILE_SCRATCH_FULL';

/** Codes that begin so name a file, its session, a part or the body of a request. */
const ABOUT_FILE = /^(UPLOAD|PART|BODY|SPOOL|FILE|CONTENT)_/;

/** Whether the server refuses this file: the same bytes would be refused again. */
export function isRefusal(error: unknown): boolean {
  if (!(error instanceof FilesApiError) || error.code === NO_ROOM) return false;
  return error.status === 422 || ((error.status === 409 || error.status === 410) && isRefusalCode(error.code));
}

/** Whether an error says that the server has not accepted a file, and nothing against the file. */
export const isNotAccepted = ({ code }: FilesApiError): boolean => code === UNFINISHED || NO_VERDICT.test(code);

/** Whether a request checked a file and came to no verdict; a busy server (FILE_CHECK_BUSY) has begun no check. */
export const isWithoutVerdict = (code: string | undefined): boolean =>
  code === 'FILE_CHECK_TIMEOUT' || code === 'FILE_CHECK_FAILED';

/** A request too large is about its file, also where a proxy says so. */
function isAboutFile(error: FilesApiError): boolean {
  if (isRefusal(error) || isNotAccepted(error) || error.status === 413 || error.code === NO_ROOM) return true;
  return error.status >= 400 && error.status < 500 && ABOUT_FILE.test(error.code);
}

/** What core refuses of one item of the media catalog, or of its file; another picture may well be taken. */
function isAboutItem({ coreError: { code, category } }: CoreFailure): boolean {
  const isRefused = ['invalid', 'refused', 'conflict', 'not_found'].includes(category);
  return isRefused && /^(MEDIA|CATALOG|FILE|CONTENT|INVALID)_/.test(code);
}

/**
 * Whether a failure ends the whole command: no sign-in, no grant, a site without its store, a server that fails or
 * cannot be reached (a TypeError of fetch). Any other failure is the end of one file.
 */
export function endsCommand(thrown: unknown): boolean {
  const error = failureBehind(thrown);
  if (error instanceof FilesApiError) return !isAboutFile(error);
  if (error instanceof CoreFailure) return !isAboutItem(error);
  return error instanceof TypeError || !(error instanceof Error);
}

/** Why something is the matter with a file, which is named once. */
export const problemLine = (file: string, { message }: Error): string =>
  message.startsWith(file) ? message : `${file}: ${message}`;

/** The line of a file whose work failed on this computer; throws what ends the command. */
export function fileProblem(file: string, error: unknown): string {
  if (endsCommand(error)) throw error;
  return `${file}: ${(error as Error).message}`;
}

/** Runs the next step of the work on a file; when it fails, the error also says what is `done` already. */
export async function afterDone<T>(done: string, next: () => Promise<T>): Promise<T> {
  try {
    return await next();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    throw new Error(`${error.message.replace(/\.$/, '')}; ${done}.`, { cause: error });
  }
}

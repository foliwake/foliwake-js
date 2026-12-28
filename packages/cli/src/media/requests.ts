// One change of the media catalog, sent until the server says what became of it. The request id is made once and goes
// with every try, so a change whose answer was lost is applied at most once. When the tries end without an answer, the
// failure says whether the change is saved or may be, and carries the id: nobody is told that a change failed which was
// saved.
import { randomBytes } from 'node:crypto';

import type { CoreCaller } from '@foliwake/core-contract';

import { FilesApiError } from '../files/files-http.js';
import { CoreFailure } from '../remote/core-failure.js';
import { RefusedFormat } from './refused-format.js';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const TRIES = 4;
const FIRST_PAUSE_MS = 500;

/** `rq_<time>_<12 random characters>`, as the server's contract has it. */
export function newRequestId(now = new Date()): string {
  const time = `${now.toISOString().slice(0, 19)}Z`.replace(/[-:]/g, '');
  const random = Array.from(randomBytes(12), (byte) => ALPHABET[byte & 31]).join('');
  return `rq_${time}_${random}`;
}

/**
 * A change that ended without its answer. `saved`: the server said that it is saved, and could not say what it left;
 * `unknown`: it may have been saved. `cause` is the failure of the last try.
 */
export class Unanswered extends Error {
  constructor(
    readonly outcome: 'saved' | 'unknown',
    readonly request: string,
    override readonly cause: Error,
  ) {
    super(cause.message, { cause });
  }
}

/** Who is asked what became of a request. */
interface AskedCatalog {
  core: CoreCaller;
  site: string;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The site's storage moved, or the server had old settings: nothing was done; the new storage takes the request. */
const MOVED = 'STORAGE_MOVED';
/** The change is saved; only what it left could not be read. */
export const ANSWER_UNAVAILABLE = 'MEDIA_ANSWER_UNAVAILABLE';

/** Whether the same request may be sent again: the server says so, or its answer never came. */
function mayRepeat(error: unknown): boolean {
  if (codeOf(error) === MOVED) return true; // also said of the bytes, by the files API
  return error instanceof CoreFailure && error.coreError.retryable;
}

/** The categories of a failure that says nothing of the change: no answer, a busy server, one that failed under way. */
const WITHOUT_VERDICT: readonly string[] = ['busy', 'unavailable', 'internal'];
/** Of those, the codes a server gives only before it writes anything. */
const NOTHING_WRITTEN: readonly string[] = ['STATE_LOCKED', MOVED];

/** Whether a try that failed so may have saved the change. */
function mayBeSaved(error: unknown): boolean {
  if (!(error instanceof CoreFailure)) return false;
  const { code, category } = error.coreError;
  return WITHOUT_VERDICT.includes(category) && !NOTHING_WRITTEN.includes(code);
}

/**
 * Refusals the catalog makes of a request it has no record of, for a reason that would have stopped every earlier try
 * too: they also answer for those. Any other refusal may be true only since, as that a page shows the picture now
 * (MEDIA_ITEM_IN_USE), and an earlier try may still be saved.
 */
const VERDICTS: ReadonlySet<string> = new Set([
  'CATALOG_REQUEST_REUSED',
  'CATALOG_UNKNOWN_ITEM',
  'CATALOG_ITEM_CHANGED',
  'CATALOG_ITEM_TRASHED',
  'CATALOG_ITEM_EXISTS',
  'CATALOG_NAME_TAKEN',
  'CATALOG_NAME_IS_ALIAS',
  'CATALOG_SAME_PATH',
  'CATALOG_KIND_DIFFERS',
  'CATALOG_SAME_STATE',
  'CATALOG_JOURNAL_FULL',
  'MEDIA_DUPLICATE',
  'MEDIA_FILE_NOT_STORED',
  'MEDIA_FILE_NOT_VERIFIED',
  'MEDIA_NAME_TRASHED',
]);

const isVerdict = (error: unknown): boolean => error instanceof CoreFailure && VERDICTS.has(error.coreError.code);

/** Whether the server refused the request, in contrast to giving no answer or failing under way. */
const isRefusal = (error: unknown): boolean =>
  error instanceof CoreFailure && !WITHOUT_VERDICT.includes(error.coreError.category);

/** What the tries of one request said so far. A save that was confirmed stays confirmed, whatever a later try says. */
class Tries {
  private isSaved = false;

  /** `isOpen`: an earlier try may have saved the change. */
  constructor(private isOpen: boolean) {}

  heard(error: unknown): void {
    this.isSaved ||= codeOf(error) === ANSWER_UNAVAILABLE;
    this.isOpen = !isVerdict(error) && (this.isOpen || mayBeSaved(error));
  }

  /** What the catalog says of the request: that it is saved is never forgotten, whatever is lost after. */
  told(state: 'applied' | 'void' | 'pending' | 'unknown'): void {
    this.isSaved ||= state === 'applied';
    this.isOpen &&= state !== 'void';
  }

  /** Whether an earlier try may be saved although the last one was refused. */
  isDoubted(last: unknown): boolean {
    return this.isOpen && !this.isSaved && isRefusal(last);
  }

  failure(request: string, last: unknown): unknown {
    if (this.isSaved) return new Unanswered('saved', request, last as Error);
    return this.isOpen ? new Unanswered('unknown', request, last as Error) : last;
  }
}

/** Runs `send` until it answers, again after a pause while its failure may be repeated. */
async function repeated<T>(send: () => Promise<T>, onFailure: (error: unknown) => void): Promise<T> {
  for (let tried = 1; ; tried += 1) {
    try {
      return await send();
    } catch (error) {
      onFailure(error);
      if (tried >= TRIES || !mayRepeat(error)) throw error;
      await pause(FIRST_PAUSE_MS * 2 ** (tried - 1));
    }
  }
}

/** What the catalog has of the request: a record, an entry that waits to be one, or nothing it knows of. */
async function stateOf({ core, site }: AskedCatalog, request: string) {
  try {
    return (await core.media.request({ site, request })).state;
  } catch {
    return 'unknown'; // then nobody can say, as before
  }
}

/** A request that is made already. `mayBeSaved`: an earlier run sent it, and nobody knows what became of it. */
export interface MadeRequest {
  id: string;
  mayBeSaved: boolean;
}

const newRequest = (): MadeRequest => ({ id: newRequestId(), mayBeSaved: false });

/**
 * Runs `send` with one request id (a new one unless one is given), again with the same id while its outcome is open.
 * A refusal that does not answer for an earlier try is not believed: the catalog is asked for the request, and when it
 * has it, the same request brings its own answer. Throws Unanswered when the change is saved without an answer, or when
 * a try may have saved it and nothing says otherwise.
 */
export async function changeOnce<T>(
  catalog: AskedCatalog,
  send: (request: string) => Promise<T>,
  { id: request, mayBeSaved }: MadeRequest = newRequest(),
): Promise<T> {
  const tries = new Tries(mayBeSaved);
  const once = () =>
    repeated(
      () => send(request),
      (error) => tries.heard(error),
    );
  try {
    return await once();
  } catch (error) {
    if (!tries.isDoubted(error)) throw tries.failure(request, error);
    const state = await stateOf(catalog, request);
    tries.told(state);
    if (state === 'unknown') throw tries.failure(request, error);
  }
  return once().catch((error: unknown) => {
    throw tries.failure(request, error);
  });
}

/** A read of the catalog, asked again when the server had old settings of the site's storage. */
export async function readOnce<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (codeOf(error) !== MOVED) throw error;
    await pause(FIRST_PAUSE_MS);
    return ask();
  }
}

/** A read among many, asked again while its failure may pass: one lost answer does not end the reading of a catalog. */
export const readPatiently = <T>(ask: () => Promise<T>): Promise<T> => repeated(ask, () => undefined);

/** The failure itself: that of the last try, for a change without an answer; the refusal, for one with advice. */
export const failureBehind = (error: unknown): unknown =>
  error instanceof Unanswered || error instanceof RefusedFormat ? error.cause : error;

/** Whether a change was refused, and surely not saved, since the item is at another revision than the one named. */
export const isOutdated = (error: unknown): boolean =>
  !(error instanceof Unanswered) && codeOf(error) === 'CATALOG_ITEM_CHANGED';

/** The code of the server's refusal; null for any other failure. */
export function codeOf(error: unknown): string | null {
  const failure = failureBehind(error);
  if (failure instanceof FilesApiError) return failure.code;
  return failure instanceof CoreFailure ? failure.coreError.code : null;
}

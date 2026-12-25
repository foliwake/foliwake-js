// One change of the media catalog, sent until the server says what became of it. The request id is made once and goes
// with every try, so a change whose answer was lost is applied at most once. When the tries end without a verdict, the
// failure says so and carries the id: nobody is told that a change failed which may have been saved.
import { randomBytes } from 'node:crypto';

import { CoreFailure } from '../remote/core-failure.js';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const TRIES = 4;
const FIRST_PAUSE_MS = 500;

/** `rq_<time>_<12 random characters>`, as the server's contract has it. */
export function newRequestId(now = new Date()): string {
  const time = `${now.toISOString().slice(0, 19)}Z`.replace(/[-:]/g, '');
  const random = Array.from(randomBytes(12), (byte) => ALPHABET[byte & 31]).join('');
  return `rq_${time}_${random}`;
}

/** A change that failed without a verdict: it may have been saved. `cause` is the failure of the last try. */
export class UnknownOutcome extends Error {
  constructor(
    readonly request: string,
    override readonly cause: Error,
  ) {
    super(cause.message, { cause });
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the same request may be sent again: the server says so, or its answer never came. */
const mayRepeat = (error: unknown): boolean => error instanceof CoreFailure && error.coreError.retryable;

/** The categories of a failure that says nothing of the change: no answer, a busy server, one that failed under way. */
const WITHOUT_VERDICT: readonly string[] = ['busy', 'unavailable', 'internal'];
/** Of those, the codes a server gives only before it writes anything. */
const NOTHING_WRITTEN: readonly string[] = ['STATE_LOCKED', 'STORAGE_MOVED'];

/** Whether a try that failed so may have saved the change. */
function mayBeSaved(error: unknown): boolean {
  if (!(error instanceof CoreFailure)) return false;
  const { code, category } = error.coreError;
  return WITHOUT_VERDICT.includes(category) && !NOTHING_WRITTEN.includes(code);
}

/** Whether the catalog itself refused the request: that also answers for its earlier tries. */
function isVerdict(error: unknown): boolean {
  if (!(error instanceof CoreFailure)) return false;
  const { code, category } = error.coreError;
  return /^(MEDIA|CATALOG)_/.test(code) && !WITHOUT_VERDICT.includes(category);
}

/**
 * Runs `send` with one new request id, again with the same id while its outcome is open. Throws UnknownOutcome when a
 * try may have saved the change and no later one says otherwise.
 */
export async function changeOnce<T>(send: (request: string) => Promise<T>): Promise<T> {
  const request = newRequestId();
  let isOpen = false;
  for (let tried = 1; ; tried += 1) {
    try {
      return await send(request);
    } catch (error) {
      isOpen ||= mayBeSaved(error);
      if (tried < TRIES && mayRepeat(error)) await pause(FIRST_PAUSE_MS * 2 ** (tried - 1));
      else throw isOpen && !isVerdict(error) ? new UnknownOutcome(request, error as Error) : error;
    }
  }
}

/** The failure itself: that of the last try, for a change of unknown outcome. */
export const failureBehind = (error: unknown): unknown => (error instanceof UnknownOutcome ? error.cause : error);

/** The code of core's refusal; null for any other failure. */
export function codeOf(error: unknown): string | null {
  const failure = failureBehind(error);
  return failure instanceof CoreFailure ? failure.coreError.code : null;
}

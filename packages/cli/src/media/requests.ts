// One change of the media catalog, sent until the server says what became of it. The request id is made once and goes
// with every try, so a change whose answer was lost is applied at most once.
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

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether the same request may be sent again: the server says so, or its answer never came. */
const mayRepeat = (error: unknown): boolean => error instanceof CoreFailure && error.coreError.retryable;

/** Runs `send` with one new request id, again with the same id while its outcome is open. */
export async function changeOnce<T>(send: (request: string) => Promise<T>): Promise<T> {
  const request = newRequestId();
  for (let tried = 1; ; tried += 1) {
    try {
      return await send(request);
    } catch (error) {
      if (tried >= TRIES || !mayRepeat(error)) throw error;
      await pause(FIRST_PAUSE_MS * 2 ** (tried - 1));
    }
  }
}

/** The code of core's refusal; null for any other failure. */
export const codeOf = (error: unknown): string | null => (error instanceof CoreFailure ? error.coreError.code : null);

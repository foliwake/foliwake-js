// The one error type of the reader. Messages name the rule and the place, never a key or a row value.
import { IndexedFileError as FormatError } from './format/errors.js';

/**
 * Why a call failed:
 *
 * - `NOT_FWIX`: the bytes are not an indexed file;
 * - `UNSUPPORTED_VERSION`: a version of the format this reader does not know;
 * - `INCOMPATIBLE_TAG`: the file's tag is not in `accept`;
 * - `DAMAGED`: the file breaks a rule of the format;
 * - `FILE_CHANGED`: the URL now answers another file than the one that was opened; open it again;
 * - `RANGE_NOT_SUPPORTED`: the server did not answer a byte range as asked (a `200`, a wrong `Content-Range`,
 *   a `Content-Encoding`, another number of bytes);
 * - `TOO_LARGE`: the file is larger than `maxWholeBytes`;
 * - `HTTP`: another status (`status` holds it), or no answer the page may read (`status` is null);
 * - `INVALID_ARGUMENT`: an option, a key part or a cursor the file cannot take; refused before any request.
 */
export type IndexedFileErrorCode =
  | 'NOT_FWIX'
  | 'UNSUPPORTED_VERSION'
  | 'INCOMPATIBLE_TAG'
  | 'DAMAGED'
  | 'FILE_CHANGED'
  | 'RANGE_NOT_SUPPORTED'
  | 'TOO_LARGE'
  | 'HTTP'
  | 'INVALID_ARGUMENT';

/** Every refusal of the reader. An aborted call rejects with its signal's reason instead. */
export class IndexedFileError extends Error {
  /** What went wrong, for code. */
  readonly code: IndexedFileErrorCode;
  /** The HTTP status of a `HTTP` error; null when there was no answer, and for every other code. */
  readonly status: number | null;

  constructor(code: IndexedFileErrorCode, message: string, options: { status?: number; cause?: unknown } = {}) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    this.name = 'IndexedFileError';
    this.code = code;
    this.status = options.status ?? null;
  }
}

export function invalidArgument(message: string): IndexedFileError {
  return new IndexedFileError('INVALID_ARGUMENT', message);
}

/** An error as a caller sees it: a refusal of the format code gets the reader's type; others stay as they are. */
export function publicError(error: unknown): unknown {
  if (!(error instanceof FormatError)) return error;
  const code = error.code === 'INVALID_INPUT' ? 'INVALID_ARGUMENT' : error.code;
  return new IndexedFileError(code, error.message);
}

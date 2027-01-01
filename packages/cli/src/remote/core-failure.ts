// The one error shape of core, as a client holds it: `CoreError` is what the server answered (or what this
// client says when the server could not answer), `CoreFailure` the thrown error that carries it.
import type { CoreError } from '@foliwake/core-contract';

import { harmlessAnswer } from '../lib/plain-text.js';

export type { CoreError };

export class CoreFailure extends Error {
  readonly coreError: CoreError;

  constructor(coreError: CoreError, cause?: unknown) {
    super(coreError.message, { cause });
    this.name = 'CoreFailure';
    this.coreError = coreError;
  }
}

/** Project commands can receive a core failure directly or with a shorter explanation for this command. */
export function projectErrorJson(error: unknown) {
  if (error instanceof CoreFailure) return { error: error.coreError };
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && error.cause instanceof CoreFailure)
    return { error: { ...error.cause.coreError, message } };
  return { error: { message } };
}

const isText = (value: unknown): boolean => typeof value === 'string';

const isField = (value: unknown): boolean => {
  const { path, message } = (value ?? {}) as Partial<Record<'path' | 'message', unknown>>;
  return (path === undefined || isText(path)) && isText(message);
};

/** Whether all that is printed of the error is there and of its kind. */
export function isCoreError(value: unknown): value is CoreError {
  const { code, message, category, fields } = (value ?? {}) as Partial<Record<keyof CoreError, unknown>>;
  const isListed = fields === undefined || (Array.isArray(fields) && fields.every(isField));
  return isText(code) && isText(message) && isText(category) && isListed;
}

/** Anything thrown, as a CoreFailure: a CoreFailure as it is, anything else as INTERNAL. */
export function toCoreFailure(error: unknown): CoreFailure {
  if (error instanceof CoreFailure) return error;
  const message = 'The operation failed unexpectedly.';
  return new CoreFailure({ code: 'INTERNAL', category: 'internal', retryable: false, message }, error);
}

/** A failure whose texts may go to a terminal; anything else as it is. */
export function harmlessFailure<T>(error: T): T | CoreFailure {
  return error instanceof CoreFailure ? new CoreFailure(harmlessAnswer(error.coreError), error) : error;
}

/**
 * What the server answers to a write that the caller's role does not allow, said by a command that asked the role
 * first (`sites.access`): the same code, and nothing was read or changed.
 */
export function roleForbids(action: string): CoreFailure {
  const message =
    `The role of this sign-in or key does not allow this operation on the site (it needs \`${action}\`). ` +
    'Nothing was changed.';
  return new CoreFailure({ code: 'ROLE_FORBIDS', category: 'forbidden', retryable: false, message });
}

/** A configuration problem; the message is shown as is (it never contains a secret). */
export class FoliwakeConfigError extends Error {
  override name = 'FoliwakeConfigError';
}

/**
 * Why a page cannot be shown (`FoliwakePageError.kind`). `not_full`: the full version was asked for, and the answer
 * does not say that it is that (`@foliwake/server/full-page`).
 */
export type PageErrorKind =
  'not_found' | 'not_allowed' | 'origin' | 'invalid' | 'unauthorized' | 'too_large' | 'not_full';

/** What the site said of a refused grant: it is not valid there, or the page is closed by another right. */
export type GrantRefusal = 'refused' | 'other-right';

/** What is known of the failure besides its kind. */
export interface PageErrorDetails {
  status?: number;
  cause?: unknown;
  grantRefusal?: GrantRefusal | null;
}

/** No whole answer, "slow down" or a server error may pass; any other answer stays the same when asked again. */
function isRetryable(kind: PageErrorKind, status: number | undefined): boolean {
  if (kind !== 'origin') return false;
  return status === undefined || status === 429 || status >= 500;
}

/** A page that cannot be shown. `status`: the origin's HTTP status when there was one. */
export class FoliwakePageError extends Error {
  override name = 'FoliwakePageError';
  readonly kind: PageErrorKind;
  readonly status?: number;
  /** Whether the same read may succeed a little later. False: something has to be changed first. */
  readonly retryable: boolean;
  /** For a refused grant (`unauthorized`): what the site said. Null for every other error, a proxy's refusal too. */
  readonly grantRefusal: GrantRefusal | null;
  constructor(kind: PageErrorKind, message: string, opts: PageErrorDetails = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.kind = kind;
    if (opts.status !== undefined) this.status = opts.status;
    this.retryable = isRetryable(kind, opts.status);
    this.grantRefusal = opts.grantRefusal ?? null;
  }
}

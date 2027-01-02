/** A configuration problem; the message is shown as is (it never contains a secret). */
export class FoliwakeConfigError extends Error {
  override name = 'FoliwakeConfigError';
}

/** Why a page cannot be shown (`FoliwakePageError.kind`). */
export type PageErrorKind = 'not_found' | 'not_allowed' | 'origin' | 'invalid' | 'unauthorized' | 'too_large';

/** What is known of the failure besides its kind. */
export interface PageErrorDetails {
  status?: number;
  cause?: unknown;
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
  constructor(kind: PageErrorKind, message: string, opts: PageErrorDetails = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.kind = kind;
    if (opts.status !== undefined) this.status = opts.status;
    this.retryable = isRetryable(kind, opts.status);
  }
}

/**
 * Why an answer to a grant is not the full page. `refused`: the grant is not valid at the site. `other-right`: the page
 * is closed by another right. `not-full`: HTTP 200, and nothing says that this is the full page of this site.
 */
export type GrantErrorReason = 'refused' | 'other-right' | 'not-full';

/** An answer to a grant that is not the full page. `kind` is `unauthorized`, or `invalid` for `not-full`. */
export class FoliwakeGrantError extends FoliwakePageError {
  override name = 'FoliwakeGrantError';
  readonly reason: GrantErrorReason;
  constructor(reason: GrantErrorReason, message: string) {
    const isAnswered = reason === 'not-full';
    super(isAnswered ? 'invalid' : 'unauthorized', message, { status: isAnswered ? 200 : 403 });
    this.reason = reason;
  }
}

import { Flags } from '@oclif/core';
import type { CoreCaller, CoreInput, CoreOutput } from '@foliwake/core-contract';
import { oneLine } from '../lib/plain-text.js';
import type { Operation } from '../core-types.js';
import { refusalReason, sample } from './display.js';
import { collect, refuse } from './read.js';
import { plainSwitch } from '../terminal.js';
import { COMMAND } from '../settings.js';
import { CoreFailure } from '../remote/core-failure.js';

export type Review = CoreOutput<'redirects.review'>;
type Input = CoreInput<'redirects.review'>;
type Result = NonNullable<CoreOutput<'channels.publish'>['result']>;
export type TableReport = NonNullable<Result['redirects']>;

export const alreadyLive = 'Nothing to publish. Live already has these redirects';
export const checkTable = `Run \`${COMMAND} redirects check\` for details.`;
export const refreshTable =
  `After fixing the source, run \`${COMMAND} preview\` for local edits or ` +
  `\`${COMMAND} preview --redirects\` for the server copy.`;

function reviewFailure(error: unknown): never {
  if (!(error instanceof CoreFailure)) throw error;
  const { code, message } = error.coreError;
  if (!['REDIRECT_REVIEW_STALE', 'REDIRECT_PREVIEW_UNKNOWN', 'PUBLISH_BAD_REQUEST', 'PUBLISH_CONFLICT'].includes(code))
    throw error;
  const next =
    code === 'PUBLISH_BAD_REQUEST' || code === 'REDIRECT_PREVIEW_UNKNOWN'
      ? `${checkTable} ${refreshTable}`
      : `Run \`${COMMAND} preview --redirects\` and review the changes again.`;
  throw new CoreFailure({ ...error.coreError, message: `${message} ${next}` }, error);
}

const redirectSwitch = (description: string) => Flags.boolean({ description, parse: plainSwitch('redirects') });

/** For `preview` and `publish`, which may name no page. */
export const redirectFlag = redirectSwitch('include the redirect table, alone when no pages are named');

const reviewChoices = {
  'accept-omissions': Flags.boolean({
    dependsOn: ['redirects'],
    description: 'agree to leave out the rows named in the review (required with --yes if any are omitted)',
    parse: plainSwitch('accept-omissions'),
  }),
  all: Flags.boolean({ description: 'show all changes and omitted rows', dependsOn: ['redirects'] }),
};

export const reviewFlags = { redirects: redirectFlag, ...reviewChoices };

/** For a command that always names pages (`page unpublish`): the table never goes alone there. */
export const pagesReviewFlags = {
  redirects: redirectSwitch('include the redirect table, in one release with the named pages'),
  ...reviewChoices,
};

export async function reviewOf(core: CoreCaller, input: Input) {
  const review = await collect(
    (cursor) => core.redirects.review({ ...input, cursor }).catch(reviewFailure),
    (page) => page.rows,
    (page) => [page.live, page.preview, page.redirectReview, page.omitted],
    true,
    'the review of the redirects',
  );
  const { live, preview, redirectReview, rows, omitted } = review;
  if (
    typeof redirectReview !== 'string' ||
    !redirectReview ||
    live !== input.expect.live ||
    preview !== input.expect.preview ||
    omitted !== rows.filter((row) => row.change === 'omitted').length
  ) {
    refuse('The redirect review does not match this request. Nothing was changed.');
  }
  return review;
}

export function reviewLines(review: Review, all: boolean) {
  const { live, preview, rows, omitted, total } = review;
  const count = (kind: string) => rows.filter((row) => row.change === kind).length;
  const removed = rows.filter((row) => 'removedIfPagesOnly' in row && row.removedIfPagesOnly).length;
  const lines = [
    oneLine(`Redirects from preview ${preview} for live ${live}`),
    `${count('added')} added, ${count('replaced')} replaced, ${count('removed')} removed, ${omitted} left out.`,
    ...sample(rows, total, all),
  ];
  if (removed) lines.push(`Live redirects removed even if only pages change — ${removed}.`);
  if (rows.some((row) => row.change === 'omitted' && row.code === 'REDIRECT_SOURCE_OCCUPIED')) {
    lines.push(
      'If an omitted redirect replaces a page you are taking off live, it needs a separate release. ' +
        'Unpublish the page first, delete its file, then run ' +
        `\`${COMMAND} preview\` and \`${COMMAND} publish --redirects\`.`,
    );
  }
  return lines;
}

export function approval(review: Review) {
  const { live, preview, redirectReview, omitted } = review;
  return {
    expect: { live, preview },
    includeRedirects: true,
    redirectReview,
    ...(omitted ? { acceptRedirectOmissions: true } : {}),
  };
}

export function reviewQuestion(action: string, review: Review, pages: boolean) {
  const omissions = review.omitted ? ` and leave out ${review.omitted} row${review.omitted === 1 ? '' : 's'}` : '';
  const fallback = pages ? ' Pages may change even if the redirects are refused.' : '';
  return `${action}${omissions}?${fallback}`;
}

export const needsOmissions = 'To leave out those rows, pass --yes --accept-omissions. Nothing was changed.';

export function resultOf(operation: Operation) {
  return operation.result as Result | undefined;
}

export function incomplete(operation: Operation, pages: boolean) {
  const result = resultOf(operation);
  const accepted = result?.accepted;
  if (typeof accepted?.pages !== 'boolean' || typeof accepted.redirects !== 'boolean')
    return 'The server did not confirm which changes took effect. Check live before trying again.';
  if (!accepted.redirects) {
    const prefix = accepted.pages ? 'The page changes were accepted. ' : '';
    const reason = result?.redirects ? refusalReason(result.redirects) : null;
    const detail = reason ? ` ${reason}` : '';
    return `${prefix}The requested redirects were not accepted.${detail} ${checkTable} ${refreshTable}`;
  }
  if (pages && !accepted.pages) return 'The redirects were accepted, but the page changes were refused.';
  return null;
}

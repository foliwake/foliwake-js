import { Flags } from '@oclif/core';
import type { CoreCaller, CoreInput, CoreOutput } from '@foliwake/core-contract';
import { oneLine } from '../lib/plain-text.js';
import type { Operation } from '../core-types.js';
import { rowText, sample } from './display.js';
import { collect, refuse } from './read.js';
import { plainSwitch } from '../terminal.js';

export type Review = CoreOutput<'redirects.review'>;
type Input = CoreInput<'redirects.review'>;
type Result = NonNullable<CoreOutput<'channels.publish'>['result']>;

export const redirectFlag = Flags.boolean({
  description: 'include the redirect table, alone when no pages are named',
  parse: plainSwitch('redirects'),
});

export const reviewFlags = {
  redirects: redirectFlag,
  'accept-omissions': Flags.boolean({
    dependsOn: ['redirects'],
    description: 'agree to leave out the rows named in the review (required with --yes if any are omitted)',
    parse: plainSwitch('accept-omissions'),
  }),
  all: Flags.boolean({ description: 'show all changes and omitted rows', dependsOn: ['redirects'] }),
};

export async function reviewOf(core: CoreCaller, input: Input) {
  const review = await collect(
    (cursor) => core.redirects.review({ ...input, cursor }),
    (page) => page.rows,
    (page) => [page.live, page.preview, page.redirectReview, page.omitted],
    true,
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
    ...sample(rows, total, rowText, all),
  ];
  if (removed) lines.push(`Live redirects removed even if only pages change — ${removed}.`);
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
    const reason = result?.redirects?.message;
    return prefix + 'The requested redirects were not accepted.' + (reason ? ' ' + oneLine(reason) : '');
  }
  if (pages && !accepted.pages) return 'The redirects were accepted, but the page changes were refused.';
  return null;
}

// The answer of a step the server runs inside one request (`migration.prepare`, `migration.commit`). When no answer
// arrives, the outcome is unknown: the server may have finished the step, refused it or never seen it, and nothing it
// records tells this request from the same one of another person. So the step is neither sent again nor looked up.
import type { Operation, OperationResult } from './core-types.js';
import { ConnectRefused } from './connect-choices.js';
import { refusalReason } from './redirects/display.js';
import { succeeded } from './render/operation-result.js';
import { type LeftOutLanguages, leftOutIn } from './render/left-out-languages.js';
import { type SitemapReport, sitemapIn, sitemapLine } from './render/sitemap.js';

const REFUSED: ReadonlySet<string> = new Set(['failed', 'conflict', 'superseded']);
/** No answer, or one that does not say how the step ended. */
const UNDECIDED: ReadonlySet<string> = new Set(['SERVER_UNREACHABLE', 'SERVER_FAILED', 'INTERNAL']);

/** Whether an error of core leaves open what the server did with the request. */
export const isUndecided = (code: string): boolean => UNDECIDED.has(code);

/** The server did not say how a step ended. */
export class OutcomeUnknown extends ConnectRefused {
  constructor(
    message: string,
    /** The operation, when the server had accepted it. */
    readonly operation: Operation | null = null,
  ) {
    super(message);
  }
}

export interface StepAnswer {
  outcome: 'succeeded' | 'refused' | 'unknown';
  /** Why it did not succeed, as one clause and the problems of the pages under it. */
  reason: string;
  code: string | null;
  siteRelease: string | null;
  generation: number | null;
  refreshPending: boolean;
  /** What the server says when it did not take the redirects of the preview as they are; null: it says nothing. */
  redirectsNote: string | null;
  /** What the server says of the sitemap, as one line; null: nothing. */
  sitemapNote: string | null;
  /** The same as the server's fields, for --json; null: it says nothing. */
  sitemap: SitemapReport | null;
  /** The pages that the server reports as left out of the links between languages; null: none, or it says nothing. */
  leftOutLanguages: LeftOutLanguages | null;
}

const without = (outcome: StepAnswer['outcome'], code: string, message: string): StepAnswer => ({
  outcome,
  reason: `${code}: ${message}`,
  code,
  siteRelease: null,
  generation: null,
  refreshPending: false,
  redirectsNote: null,
  sitemapNote: null,
  sitemap: null,
  leftOutLanguages: null,
});

function outcomeOf(result: OperationResult): StepAnswer['outcome'] {
  if (succeeded(result)) return 'succeeded';
  return REFUSED.has(result.state) ? 'refused' : 'unknown';
}

function reasonOf(result: OperationResult): string {
  const problems = result.diagnostics.map((item) => `${item.file}:${item.line}: ${item.message}`);
  const lead = `${result.code ?? result.state}: ${result.message ?? 'no message'}`;
  return [lead, ...problems].join('\n  ');
}

/** A server with redirect tables reports what became of them. */
function redirectsNoteIn({ redirects }: OperationResult): string | null {
  if (redirects?.accepted !== false) return null;
  return refusalReason(redirects) ?? 'the server does not say why.';
}

const answered = (result: OperationResult): StepAnswer => ({
  outcome: outcomeOf(result),
  reason: reasonOf(result),
  code: result.code,
  siteRelease: result.siteRelease,
  generation: result.generation,
  refreshPending: result.delivery?.state === 'pending',
  redirectsNote: redirectsNoteIn(result),
  sitemapNote: succeeded(result) ? sitemapLine(result) : null,
  sitemap: succeeded(result) ? sitemapIn(result) : null,
  leftOutLanguages: succeeded(result) ? leftOutIn(result) : null,
});

/** Sends the step once and returns its answer; a refusal is an answer too. */
export async function answerOf(send: () => Promise<OperationResult>): Promise<StepAnswer> {
  try {
    return answered(await send());
  } catch (error) {
    const coreError = (error as { coreError?: { code: string; message: string } } | null)?.coreError;
    if (!coreError) throw error;
    const outcome = isUndecided(coreError.code) ? 'unknown' : 'refused';
    return without(outcome, coreError.code, coreError.message);
  }
}

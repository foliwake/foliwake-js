// The ways a preview can go live, for facts that hold for some of them only: a public address may go with the new code
// and stay when the pages are published alone.
import { textOf } from '../release-diff/known-codes.js';
import type { Warning } from '../release-diff/read-diff.js';
import { COMMAND } from '../settings.js';

type When = NonNullable<Warning['when']>;

const RESULTS: Readonly<Record<When[number], string>> = {
  pages: "when the pages are published on live's code",
  'new-code': 'when they are published together with the new code',
  migration: `when \`${COMMAND} migration commit\` takes this preview live`,
};

/** `: when …, and when …`, after `before`; nothing when the server names no result. */
export function whenText(when: Warning['when'], before = ': '): string {
  if (when === undefined || when.length === 0) return '';
  return `${before}${when.map((each) => textOf(RESULTS, each)).join(', and ')}`;
}

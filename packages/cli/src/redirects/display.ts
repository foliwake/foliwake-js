import type { CoreOutput } from '@foliwake/core-contract';
import { Flags } from '@oclif/core';
import { oneLine } from '../lib/plain-text.js';

export const channelFlag = Flags.option({
  options: ['preview', 'live'] as const,
  description: 'which release to use (default preview)',
})();
export const allFlag = Flags.boolean({ description: 'show every row in text as well as in JSON' });
export const exitFlag = (when: string) => Flags.boolean({ description: `exit 2 ${when}` });

export const countOf = (count: number, word: string, plural = word + 's') => `${count} ${count === 1 ? word : plural}`;

type Counts = Pick<CoreOutput<'redirects.check'>, 'rows' | 'errors' | 'notes' | 'omitted'>;

export function countsOf({ rows, errors, notes, omitted }: Counts) {
  return `${countOf(rows, 'row')}, ${countOf(errors, 'error')}, ${omitted} left out, ${countOf(notes, 'note')}.`;
}

type Problem = CoreOutput<'redirects.check'>['problems'][number];
type Row = CoreOutput<'redirects.list'>['rows'][number];
type Rule = Extract<Row, { source: string }>;
type ReviewRow = CoreOutput<'redirects.review'>['rows'][number];

export function location(at: Problem['at']) {
  const tab = at.tab ? ` (${at.tab})` : '';
  return `${at.source}/${at.path}${tab} row ${at.row}`;
}

export function problemText(p: Problem) {
  const column = p.column ? `, ${p.column}` : '';
  const related = p.related ? ` See ${location(p.related)}.` : '';
  return `${p.kind} at ${location(p.at)}${column} (${p.code}). ${p.fix}${related}`;
}

function ruleText(row: Rule) {
  const destination = row.destination ? ` → ${row.destination}` : '';
  const slash = row.exactOnly ? ' (exact slash only)' : '';
  return `${row.status} ${row.source}${destination}${slash} (${location(row.at)})`;
}

function omission(code: string) {
  if (code === 'REDIRECT_SOURCE_OCCUPIED') return 'a page already uses this address';
  if (code === 'REDIRECT_TARGET_MISSING') return 'the destination is not a page in this release';
  return code;
}

export function rowText(row: Row | ReviewRow): string {
  if (!('change' in row)) return ruleText(row);
  if (row.change === 'omitted') return `Left out ${location(row.at)} (${omission(row.code)})`;
  const detail = row.withheld
    ? 'restricted address'
    : [row.before, row.after]
        .filter((r) => r !== undefined)
        .map(ruleText)
        .join(' → ');
  const fallback = 'removedIfPagesOnly' in row && row.removedIfPagesOnly ? ' (also removed with pages alone)' : '';
  return `${row.change} ${detail}${fallback}`;
}

export function sample<T>(rows: T[], total: number, render: (row: T) => string, all: boolean) {
  const shown = all ? rows : rows.slice(0, 15);
  const lines = shown.map((row) => '  ' + oneLine(render(row)));
  if (total > shown.length) lines.push(`  … ${total - shown.length} more. Use --all or --json for every row.`);
  return lines;
}

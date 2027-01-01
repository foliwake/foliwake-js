import type { CoreOutput } from '@foliwake/core-contract';
import { Flags } from '@oclif/core';
import { oneLine } from '../lib/plain-text.js';
import { coverageLines, shortPath } from './coverage.js';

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

/** What a result says of a table it did not take as it is: a message, or examples with where and what to do. */
interface RefusedTable {
  message?: string | null | undefined;
  examples?: ReadonlyArray<{ at: Problem['at']; fix: string }> | undefined;
}

/**
 * Why the server did not take a redirect table: its message, else the first example it gives, with the file and row
 * and what to do there. Null: it says neither. One rule for every command that reports such a table.
 */
export function refusalReason({ message, examples }: RefusedTable): string | null {
  if (message) return oneLine(message);
  const first = examples?.[0];
  return first ? oneLine(`${location(first.at)}. ${first.fix}`) : null;
}

function problemText(p: Problem) {
  const column = p.column ? `, ${p.column}` : '';
  const related = p.related ? ` See ${location(p.related)}.` : '';
  return `${p.kind} at ${location(p.at)}${column} (${p.code}). ${p.fix}${related}`;
}

function ruleText(row: Rule, all: boolean) {
  const path = (value: string) => (all || !row.pattern ? value : shortPath(value));
  const destination = row.destination ? ` → ${path(row.destination)}` : '';
  const slash = row.exactOnly ? ' (exact slash only)' : '';
  return `${row.status} ${path(row.pattern ?? row.source)}${destination}${slash} (${location(row.at)})`;
}

function omission(code: string) {
  if (code === 'REDIRECT_SOURCE_OCCUPIED') return 'a page already uses this address';
  if (code === 'REDIRECT_TARGET_MISSING') return 'the destination is not a page in this release';
  return code;
}

function rowText(row: Row | ReviewRow, all: boolean): string {
  if (!('change' in row)) return ruleText(row, all);
  if (row.change === 'omitted') return `Left out ${location(row.at)} (${omission(row.code)})`;
  const detail = row.withheld
    ? 'restricted address'
    : [row.before, row.after]
        .filter((r) => r !== undefined)
        .map((rule) => ruleText(rule, all))
        .join(' → ');
  const fallback = 'removedIfPagesOnly' in row && row.removedIfPagesOnly ? ' (also removed with pages alone)' : '';
  return `${row.change} ${detail}${fallback}`;
}

type Item = Problem | Row | ReviewRow;

function folderOf(rule?: Rule) {
  return rule?.pattern ?? (rule?.coverage && rule.source);
}

function folderKey(item: Item) {
  if ('kind' in item) return item.coverage && location(item.at);
  if (!('change' in item)) return folderOf(item);
  if (item.change === 'omitted' || item.withheld) return;
  return folderOf(item.after) ?? folderOf(item.before);
}

function details(item: Item) {
  if (!('change' in item)) return item.coverage ? coverageLines(item.coverage) : [];
  if (item.change === 'omitted' || item.withheld) return [];
  const lines: string[] = [];
  if (item.before?.coverage) lines.push(...coverageLines(item.before.coverage, 'Before — '));
  if (item.after?.coverage) lines.push(...coverageLines(item.after.coverage, 'After — '));
  return lines;
}

/** Reserve space for folder rules even when omissions or exact rows come first. A check can
 * report several notes with the same coverage for one physical row. */
function selection(rows: Item[], total: number) {
  const folders = new Set<string>();
  const selected = new Set<string>();
  const examples: number[] = [];
  const other: number[] = [];
  for (const [index, item] of rows.entries()) {
    const key = folderKey(item);
    if (!key || selected.has(key)) {
      if (other.length < 15) other.push(index);
      continue;
    }
    folders.add(key);
    if (selected.size === 2) continue;
    selected.add(key);
    examples.push(index);
  }
  const scope = total > rows.length ? ` in the first ${rows.length} rows` : '';
  const summary = folders.size > 2 ? `  ${folders.size} folder rules${scope}. Showing 2.` : '';
  const picked = [...other.slice(0, 15 - examples.length), ...examples].sort((a, b) => a - b);
  return { shown: picked.map((i) => rows[i]), summary };
}

export function sample(rows: Item[], total: number, all: boolean) {
  const { shown, summary } = all ? { shown: rows, summary: '' } : selection(rows, total);
  const lines = summary ? [summary] : [];
  const noted = new Set<string>();
  for (const item of shown) {
    const text = 'kind' in item ? problemText(item) : rowText(item, all);
    lines.push('  ' + oneLine(text));
    if ('kind' in item && item.coverage) {
      const key = location(item.at);
      if (noted.has(key)) continue;
      noted.add(key);
    }
    lines.push(...details(item));
  }
  if (total > shown.length) lines.push(`  … ${total - shown.length} more. Use --all or --json for every row.`);
  return lines;
}

/** Write one validated answer directly. Highlighting every JSON token can exhaust memory on a large table. */
export function writeRedirectJson(answer: unknown) {
  process.stdout.write(JSON.stringify(answer));
  process.stdout.write('\n');
}

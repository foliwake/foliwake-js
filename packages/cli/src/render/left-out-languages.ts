// The pages that `languages` of the site code leaves out of the links between languages, as the result of a preview,
// a publication, a code release or a rollback reports them (`leftOutLanguages`). The words are the ones the engine's
// dashboard uses. A server that sends no such field is told of nothing.
import type { OperationResult } from '../core-types.js';

export type LeftOutLanguages = NonNullable<OperationResult['leftOutLanguages']>;
type Group = LeftOutLanguages['groups'][number];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function isGroup(value: unknown): value is Group {
  if (!isRecord(value) || !isCount(value.pages) || !Array.isArray(value.paths)) return false;
  return [value.where, value.place, value.tag, value.reason].every((text) => typeof text === 'string');
}

/** The report in a stored result of any operation; null: it has none, or not in the form this command knows. */
export function leftOutIn(result: unknown): LeftOutLanguages | null {
  const report = isRecord(result) ? result.leftOutLanguages : null;
  if (!isRecord(report) || !isCount(report.pages) || !Array.isArray(report.groups)) return null;
  return report.groups.every(isGroup) ? (report as LeftOutLanguages) : null;
}

const pagesText = (count: number): string => `${count} ${count === 1 ? 'page' : 'pages'}`;

function groupLine({ where, place, tag, reason, pages, paths }: Group): string {
  const at = where === 'ending' ? `that ${pages === 1 ? 'ends' : 'end'} in ${place}` : `in ${place}`;
  const which = `${pagesText(pages)} ${at} (${paths.join(', ')})`;
  if (reason === 'no-lang') return `${which}: no \`lang\`; write \`lang: ${tag}\`.`;
  return `${which}: its \`lang\` does not fit \`lang: ${tag}\`.`;
}

const ADVICE =
  'No page in another language links these pages. ' +
  'Write `lang` in the front matter, or in a path mapping rule of the source.';

/**
 * The lines about the pages a result leaves out: one for each group the server lists, how many pages are in groups it
 * does not list, and once what to write. None without such pages.
 */
export function leftOutLines(result: unknown): string[] {
  const report = leftOutIn(result);
  if (report === null || report.pages === 0) return [];
  const rest = report.pages - report.groups.reduce((sum, group) => sum + group.pages, 0);
  const more = rest > 0 ? [`And ${rest} more ${rest === 1 ? 'page' : 'pages'} elsewhere, not listed.`] : [];
  return [...report.groups.map(groupLine), ...more, ADVICE];
}

// The text of `foliwake asset check`: each wrong name once with its places, then what was not checked, then a verdict
// that is never better than what was looked at.
import { problemMark } from '../lib/problem-groups.js';
import { shellWord } from '../lib/shell-word.js';
import { type FormerNames, type Place, type ReferencesReport, type WrongName, errorsIn } from '../media/references.js';
import { COMMAND, setting } from '../settings.js';
import { CLI_NAME } from '../typed-command.js';
import type { WorkingFlags } from '../working-flags.js';
import { count, elsewhereLines, firstOf, notLookedLine, unreadLine } from './usage.js';

type Checked = Extract<ReferencesReport, { state: 'read' }>;

/** So many places of one name are shown. */
const PLACES_MAX = 5;
const INDENT = '    ';

/** Each line of a file once, however often it has the name. */
function placeLines(places: readonly Place[]): string[] {
  const lines = new Set(places.map(({ file, line }) => `${INDENT}${file}:${line}`));
  return firstOf([...lines], PLACES_MAX, INDENT);
}

function problemLines(problem: WrongName): string[] {
  const { name, message, code, fix, places } = problem;
  return [
    `${problemMark(problem)} asset:${name}  [${code}]`,
    `${INDENT}${message}`,
    ...(fix === null ? [] : [`${INDENT}→ ${fix}`]),
    ...placeLines(places),
  ];
}

/** A former name may have a problem all the same, as that of an item in the trash. */
function formerLines({ name, path, places }: FormerNames, problems: readonly WrongName[]): string[] {
  const works = errorsIn(problems).some((problem) => problem.name === name) ? '' : ', and works';
  return [`ℹ asset:${name} is a former name${works}. The present one: asset:${path}`, ...placeLines(places)];
}

/** What the engine says of each name when nobody could be asked; the reason is told once instead. */
const NOBODY_ASKED = /was not checked: nobody could be asked/;

/** Another folder of the project may have had an answer, so the names without one are counted. */
function whyNotLookedUp({ catalog, site, unread }: Checked): string[] {
  const left = unread.filter(({ why }) => NOBODY_ASKED.test(why)).length;
  const what = left === 0 ? 'Nobody could be asked' : `Not looked up: ${count(left, 'reference')}`;
  if (catalog.state === 'unanswered') return [`  ${what}. ${catalog.why}`, `${INDENT}→ ${catalog.fix}`];
  if (catalog.state !== 'other-site') return [];
  return [
    `  ${what}. The working files here are of another site, ${catalog.site} (${catalog.by}).`,
    `${INDENT}→ Run the command in the folder of site ${site}, or name the site of this folder.`,
  ];
}

/** The command that tells every error of the pages here, in a linked folder too. */
function pageCheck({ config, content }: WorkingFlags): string {
  const file = config ?? (content === undefined ? (setting('CONFIG') ?? `./${CLI_NAME}.config.json`) : undefined);
  const flags = Object.entries({ config: file, content }).filter(([, value]) => value !== undefined);
  return [`${COMMAND} page check`, ...flags.map(([name, value]) => `--${name} ${shellWord(value!)}`)].join(' ');
}

function notCheckedLines(report: Checked, flags: WorkingFlags): string[] {
  const reason = whyNotLookedUp(report);
  const rows = report.unread.filter(({ why }) => reason.length === 0 || !NOBODY_ASKED.test(why));
  const others = [
    ...firstOf(rows.map(unreadLine)),
    `  Such an error hides names behind it. \`${pageCheck(flags)}\` tells the errors of the pages in full.`,
    `  In a project with several sites it needs \`--site ${shellWord(report.site)}\` too.`,
  ];
  const lines = [...reason, ...(rows.length === 0 ? [] : others)];
  return lines.length === 0 ? [] : ['Not checked:', ...lines];
}

const placesOf = (names: readonly WrongName[]): number => names.reduce((sum, { places }) => sum + places.length, 0);

/** `2 problems in 42 places, 1 warning`; null when nothing is wrong. */
function foundText(problems: readonly WrongName[]): string | null {
  const errors = errorsIn(problems);
  const warnings = problems.length - errors.length;
  const parts = [
    ...(errors.length === 0 ? [] : [`${count(errors.length, 'problem')} in ${count(placesOf(errors), 'place')}`]),
    ...(warnings === 0 ? [] : [count(warnings, 'warning')]),
  ];
  return parts.length === 0 ? null : parts.join(', ');
}

function verdict({ pages, references, complete, problems }: Checked): string {
  const found = foundText(problems);
  const read = count(pages, 'page');
  if (pages === 0) return 'Not everything could be checked: no page was read here.';
  if (!complete)
    return `Not everything could be checked. ${found === null ? 'No problem so far' : `So far: ${found}`}.`;
  if (errorsIn(problems).length > 0) return `${found}.`;
  if (references === 0) return `No page here names an item of Media (${read} read).`;
  const all = references === 1 ? `The one reference of ${read} is` : `All ${references} references of ${read} are`;
  return `${all} right${found === null ? '' : `, with ${found}`}.`;
}

function headline({ pages, references, catalog }: Checked): string {
  const read = `${count(references, 'reference')} in ${count(pages, 'page')} of the working files here`;
  return catalog.state === 'answered' ? `${read}, looked up by ${catalog.by}.` : `${read}.`;
}

/** The whole answer; `flags`: those that named the working files. */
export function referencesLines(report: ReferencesReport, flags: WorkingFlags): string[] {
  if (report.state === 'unread') return [notLookedLine(report), 'Nothing was checked.'];
  const parts = [
    [headline(report)],
    ...report.problems.map(problemLines),
    ...report.former.map((former) => formerLines(former, report.problems)),
    notCheckedLines(report, flags),
    elsewhereLines(report.elsewhere),
    [verdict(report)],
  ];
  const blocks = parts.filter((lines) => lines.length > 0);
  return blocks.flatMap((lines, at) => (at === 0 ? lines : ['', ...lines]));
}

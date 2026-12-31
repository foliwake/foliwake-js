// What a rollback changes on live, in the words of the dashboard's confirmation (History «Make live again…»,
// the Undo of a publication: admin-ui live-change/RollbackPlan.tsx and texts.ts of the engine): first whether
// every page changes (a shared header or footer, or the code), then each page with its mark (Changed, Back,
// Off, Moved) and the code. "Other pages stay as they are" is said only when it is true.
import type { RollbackPlan } from '../core-types.js';

import { oneLine } from '../lib/plain-text.js';
import { sample } from '../redirects/display.js';

type Page = RollbackPlan['pages'][number];

/** The mark of one page: Changed, Back (it returns), Off (it goes) or Moved. */
const PAGE_MARK: Record<Page['change'], string> = {
  changed: 'Changed',
  returns: 'Back',
  removed: 'Off',
  moved: 'Moved',
};

const SLOT_WORDS = { header: 'the header', footer: 'the footer' } as const;

/** Whether live already is that release: nothing would change. */
export const changesNothing = (plan: RollbackPlan): boolean =>
  plan.pages.length === 0 && !plan.code.changes && !plan.redirects?.changes;

/** A code release ID as people read it: its first 7 hex digits. */
const shortCode = (id: string): string => id.replace(/^cd_/, '').slice(0, 7);

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

const joinWords = (words: string[]): string =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** What changes on every page: the shared parts that change, then the code. Empty: only listed pages. */
function everyPageCauses(plan: RollbackPlan): string[] {
  const slots = new Set(plan.pages.flatMap((page) => (page.shared ? [page.shared] : [])));
  const causes = (['header', 'footer'] as const).filter((slot) => slots.has(slot)).map((slot) => SLOT_WORDS[slot]);
  return plan.code.changes ? [...causes, 'the code'] : causes;
}

/** «Every page changes (8): the header and the code differ from live.», or how many pages change. */
function scopeLine(plan: RollbackPlan): string {
  const causes = everyPageCauses(plan);
  if (causes.length === 0) {
    const count = plan.pages.length;
    return `${plural(count, 'page')} ${count === 1 ? 'changes' : 'change'}. Other pages stay as they are.`;
  }
  const verb = causes.length === 1 ? 'differs' : 'differ';
  return `Every page changes (${plan.pagesAfter}): ${joinWords(causes)} ${verb} from live.`;
}

/** One page: its mark, its address (or «on every page»), its title, and where a moved page is now. */
function pageLine(page: Page, markWidth: number): string {
  const where = page.shared ? `${page.path} (on every page: ${SLOT_WORDS[page.shared]})` : page.path;
  const title = page.title ? `  ${page.title}` : '';
  const now = page.change === 'moved' && page.livePath ? `  (now ${page.livePath})` : '';
  return `  ${PAGE_MARK[page.change].padEnd(markWidth)}  ${oneLine(`${where}${title}${now}`)}`;
}

function codeLine(code: RollbackPlan['code']): string {
  if (!code.changes) return 'Code: stays as it is.';
  return `Code: back to ${shortCode(code.to)} from ${shortCode(code.live)} (every page is shown with that code).`;
}

/** The plan as lines: the scope, each page, the code. */
export function rollbackPlanLines(plan: RollbackPlan, all = false): string[] {
  if (changesNothing(plan)) return ['Live already shows exactly that release: nothing would change.'];
  const markWidth = plan.pages.reduce((width, page) => Math.max(width, PAGE_MARK[page.change].length), 0);
  const lines = [scopeLine(plan), ...plan.pages.map((page) => pageLine(page, markWidth)), codeLine(plan.code)];
  const table = plan.redirects;
  if (table?.changes) {
    lines.push('The redirect table changes.');
    if (!table.complete) lines.push('The server could not compare the individual redirects.');
    else if (!table.total) lines.push('No individual rules differ.');
    else return lines.concat(sample(table.rows, table.total, all));
  }
  return lines;
}

// The text of `foliwake source remove`: the plan of the server, what each step came to, and how the run ended. The
// reasons and warnings are the server's own words.
import type { RemovePlan } from '../core-types.js';
import { oneLine } from '../lib/plain-text.js';
import { COMMAND } from '../settings.js';
import { type RemovalReport, type RemovalStep, isRepair } from '../source-removal/removal.js';
import { sizeOf } from './media.js';
import { count } from './usage.js';

const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(', ');

const warningLines = ({ warnings }: RemovePlan): string[] =>
  warnings.map(({ code, message }) => `  ! ${code}: ${message}`);

function refusalLines({ refusals }: RemovePlan): string[] {
  return refusals.flatMap(({ code, message, pages, more }) => [
    `  ${code}: ${message}`,
    ...pages.map(({ id, path }) => `    ${path}  (${id})`),
    ...(more > 0 ? [`    and ${more} more`] : []),
  ]);
}

/** Of the files the source holds: how many, and when they go. */
function filesLine({ files, retired }: RemovePlan): string {
  const { snapshots, bytes, removableAfter } = files;
  const held = `its files on the server: ${count(snapshots, 'snapshot')}, ${sizeOf(bytes)}`;
  if (removableAfter !== null) return `${held}; not before ${removableAfter}`;
  return retired === undefined ? `${held}; about a week after the removal` : held;
}

const settingsLine = ({ retired }: RemovePlan): string =>
  retired === undefined ? 'its entry in the settings' : 'its entry in the settings, which still name it';

function goesLines(plan: RemovePlan): string[] {
  const { inSettings, pages } = plan;
  return [
    'What goes:',
    ...(inSettings ? [`  ${settingsLine(plan)}`] : []),
    `  ${count(pages.previewOnly, 'page')} from the preview`,
    `  ${filesLine(plan)}`,
  ];
}

function staysLines({ pages, credentials }: RemovePlan): string[] {
  const live = pages.live === 0 ? 'live: it shows no page of this source' : `live: ${count(pages.live, 'page')} of it`;
  const names = credentials.join(', ');
  return [
    'What stays:',
    `  ${live}`,
    '  everything at the provider: nothing is deleted there',
    `  the ids of its ${count(pages.owned, 'page')}: they are never used again`,
    ...(credentials.length === 0 ? [] : [`  credentials that only this source uses: ${names}`]),
  ];
}

function headLine({ site, source, plugin, retired }: RemovePlan): string {
  const name = `Source ${source}${plugin === '' ? '' : ` (${plugin})`}`;
  if (retired === undefined) return `${name} of site ${site}: what its removal does`;
  return `${name} was taken out of site ${site} on ${retired.at} by ${retired.by}`;
}

/** What comes next, as the server says it. */
function nextLine(plan: RemovePlan): string {
  const { next, retired, files, source } = plan;
  if (next === 'blocked')
    return 'Blocked: settle what is named above, then run this again. Nothing can be done before.';
  if (next === 'wait') return waitLine(files.removableAfter);
  if (next === 'done') return `Nothing is left to do: source ${source} and its files are gone.`;
  if (isRepair(plan)) return `Next: write back the lost removals of ${quoted(plan.expect.repair)}, and nothing else.`;
  if (next === 'preview') return 'Next: a preview of every page, which the server then compares.';
  if (retired === undefined) return 'Next: take the source out, then make a preview of every page and compare it.';
  return 'Next: finish the removal: the settings, and the comparison of the preview.';
}

const waitLine = (after: string | null): string =>
  `Nothing is left to do here: the ordinary cleanup of the server removes the files${
    after === null ? '' : ` after ${after}`
  }.`;

/** Nothing of the source itself is told here: this is not about its removal. */
function repairLines(plan: RemovePlan): string[] {
  return [
    `Site ${plan.site} lost removals that were made before: ${quoted(plan.expect.repair)}`,
    `This is a repair, not the removal of source ${plan.source}: only these removals are written back.`,
  ];
}

/** The server holds nothing of it any more, or never did. */
const isGone = ({ next, inSettings, pages, files }: RemovePlan): boolean =>
  next === 'done' || (!inSettings && pages.owned === 0 && files.snapshots === 0);

function bodyLines(plan: RemovePlan): string[] {
  if (isRepair(plan)) return repairLines(plan);
  return isGone(plan) ? [headLine(plan)] : [headLine(plan), ...goesLines(plan), ...staysLines(plan)];
}

function plainPlanLines(plan: RemovePlan): string[] {
  const { preview, refusals } = plan;
  return [
    ...bodyLines(plan),
    ...(preview?.problem ? [`The preview: ${preview.problem}`] : []),
    ...(plan.warnings.length === 0 ? [] : ['Warnings:', ...warningLines(plan)]),
    ...(refusals.length === 0 ? [] : ['What stands in the way:', ...refusalLines(plan)]),
    nextLine(plan),
  ];
}

/** The whole plan. */
export const planLines = (plan: RemovePlan): string[] => plainPlanLines(plan).map(oneLine);

const DONE: Readonly<Record<RemovalStep, (plan: RemovePlan) => string>> = {
  repair: () => 'The lost removals were written back, and nothing else was done.',
  remove: ({ source, site }) => `Source ${source} is out of site ${site}: nothing reads it any more.`,
  preview: ({ preview }) =>
    preview?.problem ? 'The preview is made.' : 'The preview is made, and it is as it should be.',
  compare: ({ preview }) =>
    preview?.checked === true ? 'The server compared the preview: the files may go.' : 'The server went on.',
};

/** What a step came to. The plan after a repair is shown whole anyway. */
export function stepLines(step: RemovalStep, plan: RemovePlan): string[] {
  const more = step === 'repair' ? [] : warningLines(plan);
  return [DONE[step](plan), ...more].map(oneLine);
}

/** The last lines of a run; `again`: the command line that goes on. */
export function endLines({ outcome, plan, steps }: RemovalReport, again: string): string[] {
  const goOn = `Go on with \`${again}\``;
  const isShown = steps.length === 0;
  const isUntouched = isShown && plan?.retired === undefined;
  switch (outcome) {
    case 'planned':
      return [`Nothing was changed. \`${again}\` does it, after asking.`];
    case 'repaired':
      return [
        `Stopped after the repair: a yes to it is no yes to the removal. ${goOn}, which is about the plan above.`,
      ];
    case 'changed':
      return [
        `Stopped: the plan is not, or not surely, the one that was agreed to. Look at the new one above. ${goOn}.`,
      ];
    case 'declined':
      return [isUntouched ? 'Nothing was changed.' : `Stopped; what was done stays. ${goOn}.`];
    case 'differs':
      return [
        oneLine(`Stopped, the preview is not as it should be: ${plan?.preview?.problem ?? ''}`),
        `No file of the source goes before it is. Once the reason is settled: \`${again}\`.`,
      ];
    case 'incomplete':
      return [`Not finished: the server has a step left that it could not do, see above. Then go on: \`${again}\`.`];
    case 'waiting':
    case 'done':
      return isShown || plan === null ? [] : [oneLine(nextLine(plan))];
    default:
      return [];
  }
}

/** What a person types to agree to a repair: no source can have it as its id. */
export const REPAIR_WORD = 'write back';

/** The question before a repair, and before the removal itself. */
export const repairQuestion = ({ expect }: RemovePlan): string =>
  oneLine(
    `Type "${REPAIR_WORD}" to repair the lost removals of ${quoted(expect.repair)}; this removes no other source`,
  );

export function removalQuestion({ source, site, retired }: RemovePlan): string {
  const what = retired === undefined ? 'remove it' : 'finish its removal';
  return oneLine(`Type the source id (${source}) to ${what} from site ${site}; this cannot be undone`);
}

export const notAgreed = (plan: RemovePlan | null, source: string): string => {
  const what = plan !== null && isRepair(plan) ? 'write back the lost removals' : 'remove the source';
  return `Not a terminal: pass --confirm ${source} to ${what} without being asked. Nothing was changed.`;
};

export const commandOf = (source: string, target: string): string =>
  oneLine(`${COMMAND} source remove ${source}${target === '' ? '' : ` ${target}`}`);

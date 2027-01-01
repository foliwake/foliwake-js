// How to publish the preview that was compared: the commands `foliwake publish` takes for it in the linked folder, or
// why none is given. A command is given only when it is known what it would send.
import { EVERY_PAGE, publishCommand } from '../publish-command.js';
import { isKnown } from './known-codes.js';
import type { AskedPage } from './one-page.js';
import type { Detail, WholeDiff } from './read-diff.js';

type Publication = NonNullable<Detail['publication']>;

/** `UNKNOWN_CODE`: the server tells what a publication does with a code that this command does not know. */
export type NoCommand =
  | 'NOTHING_LIVE'
  | 'UNKNOWN_CODE'
  | 'PREVIEW_MOVED'
  | 'LIVE_MOVED'
  | 'BLOCKED'
  | 'NOTHING_TO_PUBLISH'
  | 'FOLDER_NOT_LINKED';

export interface PublishCommand {
  command: string;
  /** The new code that goes live with the pages; null: pages alone. */
  code: string | null;
}

export interface PublishStep {
  commands: PublishCommand[];
  /** Why there is no command; null when there is one. */
  reason: NoCommand | null;
}

/** Which commands there are, by what a publication does about code. */
const WAYS: Readonly<Record<Publication['code'], { alone: boolean; withCode: boolean }>> = {
  'pages-only': { alone: true, withCode: false },
  'pages-and-code': { alone: false, withCode: true },
  'code-waits': { alone: true, withCode: true },
};

const ONLY_LIVE: Readonly<Record<Publication['onlyLive'], true>> = { stay: true, 'removed-by-migration': true };

const isUnderstood = ({ code, onlyLive }: Publication): boolean => isKnown(WAYS, code) && isKnown(ONLY_LIVE, onlyLive);

/** The pages asked about that a publication sends; without `--page`, all that it sends. */
export function sentPages({ pages }: Pick<WholeDiff, 'pages'>, asked: AskedPage | null): WholeDiff['pages'] {
  return asked === null ? pages : pages.filter(({ id }) => asked.ids.includes(id));
}

function commandsFor(diff: WholeDiff, asked: AskedPage | null): PublishCommand[] {
  const { preview, detail } = diff;
  const { publication } = detail;
  if (publication === null || !isUnderstood(publication)) return [];
  const sent = sentPages(diff, asked);
  if (asked !== null && sent.length === 0) return [];
  const selection = asked === null ? EVERY_PAGE : { paths: [], pages: sent.map(({ id }) => id) };
  const alone = { command: publishCommand(selection, { expect: preview }), code: null };
  const withCode = {
    command: publishCommand(selection, { expect: preview, withCode: true }),
    code: publication.newCode,
  };
  const ways = WAYS[publication.code];
  return [...(ways.alone && sent.length > 0 ? [alone] : []), ...(ways.withCode ? [withCode] : [])];
}

function reasonAgainst({ detail }: WholeDiff): NoCommand | null {
  const { publication, warnings } = detail;
  const codes = warnings.map(({ code }) => code);
  if (publication === null) return 'NOTHING_LIVE';
  if (!isUnderstood(publication)) return 'UNKNOWN_CODE';
  if (codes.includes('PREVIEW_MOVED')) return 'PREVIEW_MOVED';
  if (codes.includes('LIVE_MOVED')) return 'LIVE_MOVED';
  return publication.blocked?.length ? 'BLOCKED' : null;
}

/**
 * `asked`: the page of `--page`; the commands then send that page alone. `isLinked`: this folder is linked to the site
 * that was compared, which `publish` needs.
 */
export function publishStep(diff: WholeDiff, asked: AskedPage | null, isLinked: boolean): PublishStep {
  const commands = commandsFor(diff, asked);
  const nothing = commands.length === 0 ? 'NOTHING_TO_PUBLISH' : null;
  const reason = reasonAgainst(diff) ?? nothing ?? (isLinked ? null : 'FOLDER_NOT_LINKED');
  return { commands: reason === null ? commands : [], reason };
}

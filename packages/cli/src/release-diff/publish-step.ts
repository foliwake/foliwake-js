// How to publish the preview that was compared: the commands `foliwake publish` takes for it in the linked folder, or
// why none is given. A command is given only when it is known what it would send.
import { COMMAND } from '../settings.js';
import type { WholeDiff } from './read-diff.js';

export type NoCommand =
  'NOTHING_LIVE' | 'PREVIEW_MOVED' | 'LIVE_MOVED' | 'BLOCKED' | 'NOTHING_TO_PUBLISH' | 'FOLDER_NOT_LINKED';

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

function commandsFor({ preview, pages, detail }: WholeDiff): PublishCommand[] {
  const { publication } = detail;
  if (publication === null) return [];
  const expect = `--expect ${preview}`;
  const alone = { command: `${COMMAND} publish ${expect}`, code: null };
  const withCode = { command: `${COMMAND} publish --with-code ${expect}`, code: publication.newCode };
  if (publication.code === 'pages-and-code') return [withCode];
  const pagesAlone = pages.length === 0 ? [] : [alone];
  return publication.code === 'code-waits' ? [...pagesAlone, withCode] : pagesAlone;
}

function reasonAgainst({ detail }: WholeDiff): NoCommand | null {
  const { publication, warnings } = detail;
  const codes = warnings.map(({ code }) => code);
  if (publication === null) return 'NOTHING_LIVE';
  if (codes.includes('PREVIEW_MOVED')) return 'PREVIEW_MOVED';
  if (codes.includes('LIVE_MOVED')) return 'LIVE_MOVED';
  return publication.blocked?.length ? 'BLOCKED' : null;
}

/** `isLinked`: this folder is linked to the site that was compared, which `publish` needs. */
export function publishStep(diff: WholeDiff, isLinked: boolean): PublishStep {
  const commands = commandsFor(diff);
  const nothing = commands.length === 0 ? 'NOTHING_TO_PUBLISH' : null;
  const reason = reasonAgainst(diff) ?? nothing ?? (isLinked ? null : 'FOLDER_NOT_LINKED');
  return { commands: reason === null ? commands : [], reason };
}

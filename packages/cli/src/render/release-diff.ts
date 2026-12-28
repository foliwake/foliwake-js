// `foliwake release diff` for people: the warnings first, then both releases and their code, the pages, and how to
// publish. Nothing here says more than the server's answer.
import type { Detail } from '../release-diff/read-diff.js';
import type { NoCommand, PublishStep } from '../release-diff/publish-step.js';
import type { ReleaseDiff } from '../release-diff/release-diff.js';
import { harmless } from '../lib/plain-text.js';
import { COMMAND } from '../settings.js';
import { counted } from './release-diff-items.js';
import { pagesLines } from './release-diff-pages.js';
import { warningLines } from './release-diff-warnings.js';

const C = COMMAND;

type Release = Detail['releases']['preview'];
type Publication = NonNullable<Detail['publication']>;

const timeText = (iso: string): string => `${iso.replace('T', ' ').slice(0, 16)} UTC`;

function sourcesText({ sources }: Release): string {
  if (sources === null) return 'not recorded';
  if (sources.length === 0) return 'none';
  return sources
    .map(({ id, snapshot, revision }) => `${id}=${snapshot}${revision === null ? '' : ` (${revision})`}`)
    .join(', ');
}

const revisionsText = ({ codeRevisions }: Release): string =>
  codeRevisions.length === 0 ? 'revision not recorded' : `from ${codeRevisions.join(', ')}`;

function releaseLines(name: string, release: Release): string[] {
  return [
    `${name}  release ${release.generation} · ${timeText(release.at)} · ${release.id}`,
    `         code ${release.code}, ${revisionsText(release)}`,
    `         source snapshots: ${sourcesText(release)}`,
  ];
}

function releasesLines({ releases, sameCode }: Detail): string[] {
  const live = releases.live === null ? ['Live     nothing yet'] : releaseLines('Live   ', releases.live);
  const same = sameCode ? 'the same on both' : 'not the same on both';
  return [
    '',
    ...releaseLines('Preview', releases.preview),
    ...live,
    ...(sameCode === null ? [] : [`Code     ${same}`]),
  ];
}

const MAY_DIFFER = 'what goes live may then differ byte for byte from the stored pages compared here';

function codeText({ code, newCode }: Publication): string {
  if (code === 'pages-only') return 'A publication sends pages, and live keeps its code.';
  if (code === 'pages-and-code') {
    return (
      `The preview was prepared for new code ${newCode}, which is not live. Pages and code go live together, as one ` +
      `release, for which every live page is built again on that code: ${MAY_DIFFER}.`
    );
  }
  return (
    `New code ${newCode} waits in the preview. Pages may go live before it: they are built again on live's code, and ` +
    `${MAY_DIFFER}.`
  );
}

const STAY = 'The pages only on live stay there.';

const removedByMigration = (preview: string): string =>
  `A migration made this preview. \`${C} publish\` leaves the pages only on live, also with --with-code, which ` +
  `prepares another preview. \`${C} migration commit\` of ${preview} itself takes them off live when it is accepted.`;

function onlyLiveLines({ onlyLive, preview, detail }: ReleaseDiff): string[] {
  if (onlyLive.length === 0 || detail.publication === null) return [];
  return [detail.publication.onlyLive === 'stay' ? STAY : removedByMigration(preview)];
}

const againstText: Readonly<Record<string, (source: string | null) => string>> = {
  SNAPSHOT_CHANGED: (source) => `source ${source ?? '(not named)'} has another snapshot now`,
  CODE_CHANGED: () => 'the code changed after the preview was made',
  PREVIEW_UNVERIFIED: () => 'the source snapshots of the preview are not recorded',
};

function blockedLines({ blocked }: Publication): string[] {
  if (blocked === null) return ['Not known: whether something stands against a publication now.'];
  if (blocked.length === 0) return [];
  const reasons = blocked.map(({ code, source }) => againstText[code]?.(source) ?? code);
  return [`Known now against a publication (this may be overstated): ${reasons.join('; ')}.`];
}

const NO_COMMAND: Readonly<Record<NoCommand, string>> = {
  NOTHING_LIVE: 'nothing is live yet, and what a publication would do then is not told',
  PREVIEW_MOVED: `the preview is another one now. Run \`${C} release diff\` again`,
  LIVE_MOVED: `live is another release now, and other pages may differ from it. Run \`${C} release diff\` again`,
  BLOCKED: `see what is known against a publication. \`${C} preview\` makes a new preview to review`,
  NOTHING_TO_PUBLISH: 'the preview changes no page on live and has no new code',
  FOLDER_NOT_LINKED: `\`${C} publish\` works in the folder that is linked to the site, and this one is not`,
};

/** The listed pages that `publish` does not send. With new code every live page is built again, whatever its role. */
function notSentText({ detail, onlyLive }: ReleaseDiff): string {
  const isWithCode = detail.publication?.code === 'pages-and-code';
  const roles = isWithCode ? 0 : detail.pages.filter(({ change }) => change === 'role').length;
  const left = [
    ...(onlyLive.length > 0 ? [`${counted(onlyLive.length, 'page')} only on live`] : []),
    ...(roles > 0 ? [`${counted(roles, 'page')} whose stored page is the same`] : []),
  ];
  return left.length === 0 ? '' : ` Not sent: ${left.join(', ')}.`;
}

function sendsText(diff: ReleaseDiff): string {
  const count = counted(diff.pages.length, 'page');
  if (diff.page !== null) return `It sends every page that is new or differs (${count}), not only the one shown here.`;
  return `It sends the pages that are new, changed or moved (${count}).${notSentText(diff)}`;
}

function commandLines(diff: ReleaseDiff, { commands }: PublishStep): string[] {
  const label = (code: string | null) => (code === null ? 'pages alone' : `pages together with code ${code}`);
  return [...commands.map(({ command, code }) => `  ${command}   # ${label(code)}`), sendsText(diff)];
}

function publishLines(diff: ReleaseDiff): string[] {
  const { publication } = diff.detail;
  const { reason } = diff.publish;
  const facts =
    publication === null ? [] : [codeText(publication), ...onlyLiveLines(diff), ...blockedLines(publication)];
  const step = reason === null ? commandLines(diff, diff.publish) : [`No command to publish: ${NO_COMMAND[reason]}.`];
  return ['', 'Publishing', ...facts, ...step];
}

/** A title or a name cannot break a line or steer the terminal. */
const oneLine = (line: string): string => harmless(line.replace(/[\r\n\t\u2028\u2029]+/g, ' '));

const PART_ONLY = 'This comparison is not complete: what is marked as not known or not compared may hide a loss.';

export function releaseDiffLines(diff: ReleaseDiff): string[] {
  const lines = [
    ...warningLines(diff),
    ...(diff.detail.complete ? [] : [PART_ONLY]),
    ...releasesLines(diff.detail),
    ...pagesLines(diff),
    ...publishLines(diff),
  ];
  return lines.map(oneLine);
}

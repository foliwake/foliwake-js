// `foliwake release diff` for people: the warnings first, then both releases and their code, the pages, and how to
// publish. Nothing here says more than the server's answer.
import { isKnown, wordsOf } from '../release-diff/known-codes.js';
import type { Detail } from '../release-diff/read-diff.js';
import { type NoCommand, type PublishCommand, sentPages } from '../release-diff/publish-step.js';
import type { ReleaseDiff } from '../release-diff/release-diff.js';
import { oneLine } from '../lib/plain-text.js';
import { redirectChangesIn, redirectsText } from '../redirect-changes.js';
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

const CODE_TEXTS: Readonly<Record<Publication['code'], (newCode: string | null) => string>> = {
  'pages-only': () => 'A publication sends pages, and live keeps its code.',
  'pages-and-code': (newCode) =>
    `The preview was prepared for new code ${newCode}, which is not live. Pages and code go live together, as one ` +
    `release, for which every live page is built again on that code: ${MAY_DIFFER}.`,
  'code-waits': (newCode) =>
    `New code ${newCode} waits in the preview. Pages may go live before it: they are built again on live's code, and ` +
    `${MAY_DIFFER}.`,
};

const codeText = ({ code, newCode }: Publication): string =>
  wordsOf(CODE_TEXTS, code, (shown) => () => `What a publication does about code: ${shown}.`)(newCode);

const STAY = 'The pages only on live stay there.';

/** Only for code that waits is there a --with-code: a migration on live's own code leaves nothing to release. */
function removedByMigration(preview: string, { code }: Publication): string {
  const withCode = code === 'code-waits' ? ', also with --with-code, which prepares another preview' : '';
  return (
    `A migration made this preview. \`${C} publish\` leaves the pages only on live${withCode}. ` +
    `\`${C} migration commit\` of ${preview} itself takes them off live when it is accepted.`
  );
}

type OnlyLiveText = (preview: string, publication: Publication) => string;

const ONLY_LIVE_TEXTS: Readonly<Record<Publication['onlyLive'], OnlyLiveText>> = {
  stay: () => STAY,
  'removed-by-migration': removedByMigration,
};

/** Said when there are such pages; an unknown code always, since no command is given then. */
function onlyLiveLines({ onlyLive, preview }: ReleaseDiff, publication: Publication): string[] {
  const code = publication.onlyLive;
  if (onlyLive.length === 0 && isKnown(ONLY_LIVE_TEXTS, code)) return [];
  const text = wordsOf(ONLY_LIVE_TEXTS, code, (shown) => () => `What becomes of pages only on live: ${shown}.`);
  return [text(preview, publication)];
}

const AGAINST: Readonly<Record<string, (source: string | null) => string>> = {
  SNAPSHOT_CHANGED: (source) => `source ${source ?? '(not named)'} has another snapshot now`,
  CODE_CHANGED: () => 'the code changed after the preview was made',
  PREVIEW_UNVERIFIED: () => 'the source snapshots of the preview are not recorded',
};

function blockedLines({ blocked }: Publication): string[] {
  if (blocked === null) return ['Not known: whether something stands against a publication now.'];
  if (blocked.length === 0) return [];
  const reasons = blocked.map(({ code, source }) => wordsOf(AGAINST, code, (shown) => () => shown)(source));
  return [`Known now against a publication (this may be overstated): ${reasons.join('; ')}.`];
}

const NO_COMMAND: Readonly<Record<NoCommand, string>> = {
  NOTHING_LIVE: 'nothing is live yet, and what a publication would do then is not told',
  UNKNOWN_CODE: 'the server tells what it would do with a code that this command does not know. Update the CLI',
  PREVIEW_MOVED: `the preview is another one now. Run \`${C} release diff\` again`,
  LIVE_MOVED: `live is another release now, and other pages may differ from it. Run \`${C} release diff\` again`,
  BLOCKED: `see what is known against a publication. \`${C} preview\` makes a new preview to review`,
  NOTHING_TO_PUBLISH: 'the preview changes no page on live and has no new code',
  FOLDER_NOT_LINKED: `\`${C} publish\` works in the folder that is linked to the site, and this one is not`,
};

function noCommandText({ page }: ReleaseDiff, reason: NoCommand): string {
  if (reason !== 'NOTHING_TO_PUBLISH' || page === null) return NO_COMMAND[reason];
  return `a publication sends nothing of ${page.asked}. \`${C} release diff\` shows all that it sends`;
}

/** A publication of pages leaves the redirects of live; new code and a migration may bring those of the preview. */
function redirectLines({ detail }: ReleaseDiff): string[] {
  const changes = redirectChangesIn(detail);
  if (changes === null) return [];
  const what = `Redirects of the whole site differ from live: ${redirectsText(changes)}.`;
  return [`${what} They go live with new code or a migration when the server accepts them then, not with pages alone.`];
}

/** The listed pages that `publish` without new code does not send. */
function notSentText({ detail, onlyLive }: ReleaseDiff): string {
  const roles = detail.pages.filter(({ change }) => change === 'role').length;
  const left = [
    ...(onlyLive.length > 0 ? [`${counted(onlyLive.length, 'page')} only on live`] : []),
    ...(roles > 0 ? [`${counted(roles, 'page')} whose stored page is the same`] : []),
  ];
  return left.length === 0 ? '' : ` Not sent: ${left.join(', ')}.`;
}

function pagesAloneText(diff: ReleaseDiff): string {
  const { pages, page } = diff;
  if (page === null) {
    return `Sends the pages that are new, changed or moved (${counted(pages.length, 'page')}).${notSentText(diff)}`;
  }
  const sent = sentPages(diff, page);
  const others = pages.length - sent.length;
  const left = others === 0 ? '' : ` Not sent: ${counted(others, 'other page')} that the preview changes.`;
  return `Sends ${sent.map(({ id }) => id).join(' and ')} alone.${left}`;
}

const OTHER_EDITS = 'It is refused when a live page that is not named has edits too: they cannot wait for later.';

/** New code takes every live page, named or not; a new page goes along only when it is sent. */
function withCodeText(diff: ReleaseDiff, code: string): string {
  const { page, detail } = diff;
  const added = sentPages(diff, page).filter(({ change }) => change === 'new').length;
  const adds = added === 0 ? '' : `, and adds the pages that are new in the preview (${counted(added, 'page')})`;
  const others = page === null ? 0 : detail.total - page.ids.length;
  const more =
    others === 0
      ? ''
      : ` ${counted(others, 'page')} that ${others === 1 ? 'differs is' : 'differ are'} not shown here. ${OTHER_EDITS}`;
  return `Builds every live page again on code ${code}${adds}. All of it goes live as one release.${more}`;
}

/** A command and, under it, what that one sends. */
const commandLines = (diff: ReleaseDiff, { command, code }: PublishCommand): string[] => [
  `  ${command}`,
  `      ${code === null ? pagesAloneText(diff) : withCodeText(diff, code)}`,
];

function publishLines(diff: ReleaseDiff): string[] {
  const { publication } = diff.detail;
  const { commands, reason } = diff.publish;
  const facts =
    publication === null
      ? []
      : [
          codeText(publication),
          ...onlyLiveLines(diff, publication),
          ...redirectLines(diff),
          ...blockedLines(publication),
        ];
  const step =
    reason === null
      ? commands.flatMap((each) => commandLines(diff, each))
      : [`No command to publish: ${noCommandText(diff, reason)}.`];
  return ['', 'Publishing', ...facts, ...step];
}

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

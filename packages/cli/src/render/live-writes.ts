// The changes that stopped on their way to live, for the question of `operation recover`: what each one is, its pages,
// version or commit, when it began, and the redirects that the server names. The dashboard asks the same.
import type { SiteStatus } from '../core-types.js';
import { oneLine } from '../lib/plain-text.js';

/** One operation of `sites.status`. */
export type LiveWrite = SiteStatus['operations'][number];

const pagesText = (ids: readonly string[]): string =>
  ids.length === 0 ? 'pages' : `${ids.length} page${ids.length === 1 ? '' : 's'}: ${ids.join(', ')}`;

/** `release 4 (sr_…)`; the ID alone when no recorded operation made it. */
function releaseText(release: string | null, { operations }: SiteStatus): string {
  if (release === null) return 'the release before';
  const made = operations.find((operation) => operation.site_release === release && operation.generation !== null);
  return made ? `release ${made.generation} (${release})` : `release ${release}`;
}

/** `site code 7af01c2`, by the commit it was made from; else by its own ID. */
function codeText(release: string | null, revision: string | null, { operations }: SiteStatus): string {
  const known = operations.find((operation) => operation.code_release === release && operation.source_revision);
  const commit = revision ?? (release === null ? null : known?.source_revision);
  if (commit) return `site code ${commit.replace(/^git:/, '').slice(0, 7)}`;
  return release === null ? 'site code of an unknown commit' : `site code ${release}`;
}

function changeText(write: LiveWrite, status: SiteStatus): string {
  const { kind, pages, rollback_to: to, code_release: code, source_revision: revision } = write;
  switch (kind) {
    case 'content_publish':
      return pages.length === 0 ? 'Publication of redirects only' : `Publication of ${pagesText(pages)}`;
    case 'unpublish':
      return `Taking off live ${pagesText(pages)}`;
    case 'rollback_full':
      return `Making ${releaseText(to, status)} live again, its pages and its code`;
    case 'code_release':
      return `New ${codeText(code, revision, status)} for every live page`;
    case 'rollback_code':
      return `Earlier ${codeText(to ?? code, revision, status)} for every live page`;
    case 'site_migration':
      return `New ${codeText(code, revision, status)}, and every page of the site as prepared with it`;
    default:
      return `A change to live (${kind})`;
  }
}

/** A publication without pages is about redirects alone and says so already. */
function redirectsText({ kind, pages, redirects }: LiveWrite): string {
  if (!redirects || (kind === 'content_publish' && pages.length === 0)) return '';
  return kind === 'content_publish' ? ', and redirects' : ', with a change of redirects';
}

const timeText = (iso: string): string => `${iso.replace('T', ' ').slice(0, 16)} UTC`;

/** `Publication of 2 pages: help, about, and redirects (started 2026-12-30 09:14 UTC)`. */
export const liveWriteText = (write: LiveWrite, status: SiteStatus): string =>
  oneLine(`${changeText(write, status)}${redirectsText(write)} (started ${timeText(write.created_at)})`);

const MAY_GO_LIVE =
  'Recovery first checks what arrived. What did not arrive may go live now, as it was confirmed then. It also tries ' +
  'to settle the other interrupted work of this site. No operation is started again.';

const REDIRECTS_UNKNOWN = 'Where no redirects are named, the server does not say whether they change too.';

/** What is said before the question. `isAgain`: another change stopped after a yes. */
export function liveWriteLines(writes: readonly LiveWrite[], status: SiteStatus, isAgain: boolean): string[] {
  const isUnknown = writes.some(({ redirects }) => !redirects);
  return [
    ...(isAgain ? ['Something else stopped meanwhile, so nothing was finished yet. This is the list now.'] : []),
    'This stopped on its way to live, and whether it arrived is not known:',
    ...writes.map((write) => `  - ${liveWriteText(write, status)}`),
    ...(isUnknown ? [REDIRECTS_UNKNOWN] : []),
    MAY_GO_LIVE,
  ];
}

/** The same when the server knows of such changes and the list cannot be read. */
export const unreadWriteLines = (reason: string): string[] => [
  `Something stopped on its way to live, and what it is could not be read: ${oneLine(reason)}`,
  'A yes is for whatever stopped on its way, also what stops until then, unless the command line names the changes.',
  MAY_GO_LIVE,
];

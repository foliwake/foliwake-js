// The whole answer of `channels.changes` with `detail`: how the current preview differs from live, page by page. The
// server gives the pages a part at a time, each part about the same two releases. When one of them is another one
// meanwhile, the reading starts again, a few times at most.
import { failureOf } from '../command-error.js';
import type { ChannelChanges, CoreCaller } from '../core-types.js';
import { isUnknownWord } from '../media/ask-versions.js';
import { CoreFailure } from '../remote/core-failure.js';
import { COMMAND } from '../settings.js';

const C = COMMAND;

export type Detail = NonNullable<ChannelChanges['detail']>;
export type ChangedPage = Detail['pages'][number];
export type Warning = Detail['warnings'][number];

/** The answer with the pages of all its parts: `detail.cursor` is null. */
export type WholeDiff = Pick<ChannelChanges, 'preview' | 'live' | 'pages' | 'onlyLive'> & { detail: Detail };

/** `isExplained`: every part that is not complete names a page that could not be compared. */
export interface ReadDiff {
  diff: WholeDiff;
  isExplained: boolean;
}

const TRIES = 3;

/** The refusals that say: one of the two releases is another one now. */
const MOVED: ReadonlySet<string> = new Set(['PREVIEW_CHANGED', 'CURSOR_STALE', 'RELEASE_CHANGED']);

/** Another answer that is read for the comparison is about other releases: the reading starts again. */
export const releaseChanged = () =>
  new CoreFailure({
    code: 'RELEASE_CHANGED',
    category: 'conflict',
    retryable: true,
    message: 'The preview or live changed while they were read.',
  });

const noPreview = (site: string) =>
  new CoreFailure({
    code: 'NO_PREVIEW',
    category: 'not_found',
    retryable: false,
    message: `Site ${site} has no preview to compare with live: \`${C} preview\` in the linked folder makes one.`,
  });

const keepsMoving = (cause: unknown) =>
  new CoreFailure(
    {
      code: 'RELEASES_MOVED',
      category: 'conflict',
      retryable: true,
      message: `The preview or live changed each of the ${TRIES} times they were read: nothing was compared.`,
    },
    cause,
  );

const olderServer = (cause?: unknown) =>
  new CoreFailure(
    {
      code: 'DETAIL_UNSUPPORTED',
      category: 'unavailable',
      retryable: false,
      message: 'The server is older than this command: it cannot tell how the preview differs from live. Update it.',
    },
    cause,
  );

const brokenList = () =>
  new CoreFailure({
    code: 'ANSWER_INCOMPLETE',
    category: 'internal',
    retryable: true,
    message: 'The list of pages that the server sent is not whole, or names a page twice: nothing was compared.',
  });

async function currentPreview(core: CoreCaller, site: string): Promise<string> {
  const { preview } = await core.sites.status({ site });
  if (preview === null) throw noPreview(site);
  return preview.site_release;
}

type Part = ChannelChanges & { detail: Detail };

async function partAfter(core: CoreCaller, about: { site: string; preview: string }, cursor: string | null) {
  const input = { ...about, detail: true, ...(cursor === null ? {} : { cursor }) };
  const answer = await core.channels.changes(input).catch(async (error: unknown) => {
    if (isUnknownWord(await failureOf(error))) throw olderServer(error);
    throw error;
  });
  if (answer.detail === undefined) throw olderServer();
  return answer as Part;
}

async function partsOf(core: CoreCaller, about: { site: string; preview: string }): Promise<[Part, ...Part[]]> {
  const first = await partAfter(core, about, null);
  const parts: [Part, ...Part[]] = [first];
  const seen = new Set<string>();
  takeNew(first, seen);
  let { cursor } = first.detail;
  while (cursor !== null) {
    const part = await partAfter(core, about, cursor);
    takeNew(part, seen);
    parts.push(part);
    ({ cursor } = part.detail);
  }
  if (parts.some(({ detail }) => detail.total !== seen.size)) throw brokenList();
  return parts;
}

/** Notes the pages of a part. Each part that is not the whole list brings pages, and none that came before. */
function takeNew({ detail }: Part, seen: Set<string>): void {
  if (detail.pages.length === 0 && (detail.total !== 0 || detail.cursor !== null)) throw brokenList();
  for (const { id } of detail.pages) {
    if (seen.has(id)) throw brokenList();
    seen.add(id);
  }
}

const warningKey = ({ code, page, when }: Warning): string => JSON.stringify([code, page, when]);

/** Each warning once, those about a page first: every part repeats the ones about the whole. */
function eachOnce(warnings: readonly Warning[]): Warning[] {
  const once = [...new Map(warnings.map((warning) => [warningKey(warning), warning])).values()];
  return [...once.filter(({ page }) => page !== null), ...once.filter(({ page }) => page === null)];
}

/** `unread` as soon as one part could not ask: a missing name is then never told as an item that is gone. */
function namesOf(details: readonly Detail[]): Detail['names'] {
  const told = details.map(({ names }) => names);
  if (told.includes('unread')) return 'unread';
  return told.includes('read') ? 'read' : null;
}

/** A part that is not complete says which page is the reason; without that, any page may be concerned. */
const isExplained = ({ detail }: Part): boolean =>
  detail.complete || detail.warnings.some(({ code, page }) => code === 'PAGE_NOT_COMPARED' && page !== null);

function joined(parts: [Part, ...Part[]]): WholeDiff {
  const { preview, live, pages, onlyLive } = parts[0];
  const details = parts.map(({ detail }) => detail);
  const last = details.at(-1) as Detail;
  const detail: Detail = {
    ...last,
    warnings: eachOnce(details.flatMap(({ warnings }) => warnings)),
    complete: details.every(({ complete }) => complete),
    partsKnown: details.every(({ partsKnown }) => partsKnown),
    names: namesOf(details),
    pages: details.flatMap((each) => each.pages),
  };
  return { preview, live, pages, onlyLive, detail };
}

/** Runs `read` for the current preview, and again from the start when a release moved meanwhile. */
export async function withCurrentPreview<T>(
  core: CoreCaller,
  site: string,
  read: (preview: string) => Promise<T>,
): Promise<T> {
  let moved: unknown;
  for (let tries = 0; tries < TRIES; tries += 1) {
    try {
      return await read(await currentPreview(core, site));
    } catch (error) {
      if (!MOVED.has((await failureOf(error)).coreError.code)) throw error;
      moved = error;
    }
  }
  throw keepsMoving(moved);
}

/** How `preview` differs from live, whole. */
export async function readDiff(core: CoreCaller, about: { site: string; preview: string }): Promise<ReadDiff> {
  const parts = await partsOf(core, about);
  return { diff: joined(parts), isExplained: parts.every(isExplained) };
}

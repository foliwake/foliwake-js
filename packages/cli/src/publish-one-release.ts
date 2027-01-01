// `foliwake publish` with new site code: the code and the pages go live as one release, which one
// `foliwake release rollback` undoes. The server's whole-site migration does it:
//   1. the sources still select the snapshots the reviewed preview was built from;
//   2. `migration.prepare` rebuilds every live page, and the chosen new pages, on the new code as the preview;
//   3. that preview holds the reviewed content on the reviewed code, every chosen page and every live page, and changes
//      no page that was not chosen; what the server tells of the pictures and files of the chosen pages is as in the
//      reviewed one (reviewed-content.ts);
//   4. live and the preview are still the ones of steps 2 and 3, and `migration.commit` makes exactly that pair live;
//   5. the preview is built again on the code that is live now, for the server only: it may hold newer sources, so the
//      folder never takes it as reviewed, and the next publication needs a new `foliwake preview`. Without this step
//      the preview counts as new code that waits for its release as soon as live goes back to the old code, and such a
//      preview takes no new pages.
// Live changes in step 4 only, in one write; a stop before it leaves live as it was, one after it changes no page.
//
// Between the check of step 4 and the write, live can still move: `migration.commit` takes no expected live release.
// The engine then refuses the release, unless live moved by publications of pages alone and the preview holds each of
// those pages from the same source at the same address. In that case nothing is lost, but the release before this one
// is the other publication, so one rollback goes back to that.
import type { CoreCaller, SiteStatus } from './core-types.js';
import { ConnectRefused, type ConnectIO } from './connect.js';
import {
  NOTHING_LIVE,
  type NewCode,
  type SourceInputs,
  namedPages,
  pageCount,
  redirectsQuestion,
} from './publish-code.js';
import { EVERY_PAGE, type Selection, previewAgain as previewAdvice } from './publish-command.js';
import { redirectsText } from './redirect-changes.js';
import { type PreviewContent, changedSince, previewContent } from './reviewed-content.js';
import { COMMAND } from './settings.js';
import { type LeftOutLanguages, leftOutLines } from './render/left-out-languages.js';
import type { SitemapReport } from './render/sitemap.js';
import { OutcomeUnknown, type StepAnswer, answerOf } from './step-answer.js';
import { waitForCommit } from './remote/wait-slices.js';

const C = COMMAND;

/** The reviewed preview with its code, and the pages chosen from it. */
export interface OneRelease {
  site: string;
  reviewed: string;
  /** What the reviewed preview has on the chosen pages. */
  content: PreviewContent;
  newCode: NewCode;
  /** The chosen pages the preview changes. */
  pages: string[];
  /** Every page of the preview that is not on live, chosen or not. */
  newPages: string[];
  /** What was named on the command line, for the command that a refusal names. */
  chosen: Selection;
  /** Asks the person who agreed to the release; null: the command line did. */
  confirm: ((question: string) => Promise<boolean>) | null;
}

const previewAgain = ({ chosen }: OneRelease): string => previewAdvice(chosen, { withCode: true });

export interface LiveRelease {
  siteRelease: string | null;
  generation: number | null;
  /** The pages that the server reports as left out of the links between languages; null: none. */
  leftOutLanguages: LeftOutLanguages | null;
  /** What the server says of the sitemap of the release; null: nothing. */
  sitemap: SitemapReport | null;
}

const refusal = (...lines: string[]): ConnectRefused => new ConnectRefused(lines.join('\n'));

/** Why the sources no longer give the reviewed content, or null when they do. */
export function sourcesMoved(
  selected: Array<{ id: string; snapshot: string | null }>,
  inputs: SourceInputs,
): string | null {
  if (!inputs) return 'the source snapshots it was built from are not recorded on the server';
  for (const [source, input] of Object.entries(inputs)) {
    const now = selected.find((candidate) => candidate.id === source)?.snapshot ?? null;
    if (now !== input.snapshot) return `source ${source} selects ${now ?? 'no snapshot'} now, not ${input.snapshot}`;
  }
  return null;
}

async function checkSources(core: CoreCaller, request: OneRelease): Promise<void> {
  const { sources } = await core.sources.list({ site: request.site });
  const selected = sources.map((source) => ({ id: source.id, snapshot: source.selected?.snapshot ?? null }));
  const moved = sourcesMoved(selected, request.newCode.inputs);
  if (!moved) return;
  throw refusal(
    `The pages of preview ${request.reviewed} changed on the server since it was built (${moved}).`,
    `${NOTHING_LIVE} ${previewAgain(request)}`,
  );
}

const sameInputs = (a: SourceInputs, b: SourceInputs): boolean => {
  const sources = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...sources].every((source) => a?.[source]?.snapshot === b?.[source]?.snapshot);
};

/** Why the prepared preview is not the reviewed content on the reviewed code for this live, or null when it is. */
export function preparedDifference(status: SiteStatus, prepared: string, newCode: NewCode): string | null {
  const version = status.previewVersion;
  if (version?.site_release !== prepared) return `The preview is no longer ${prepared}`;
  if (version.code_release !== newCode.code) return `The prepared preview has code ${version.code_release}`;
  if (!sameInputs(version.inputs, newCode.inputs))
    return 'The prepared preview was built from other source snapshots than the reviewed one';
  if (status.live?.site_release !== newCode.live.siteRelease)
    return `Live changed while the release was prepared (${status.live?.site_release ?? 'nothing'} is live now)`;
  return null;
}

const named = (pages: ReadonlyArray<{ id: string; path: string }>): string =>
  pages.map(({ id, path }) => `${id} (${path})`).join(', ');

/** What one prepared preview must hold: `add` joins live, and only `expected` may have other text than live. */
interface PreparedSet {
  add: readonly string[];
  expected: readonly string[];
}

/** The selection with these pages too; when nothing was chosen, all go live anyway. */
function withPages({ paths, pages }: Selection, more: ReadonlyArray<{ id: string }>): Selection {
  if (paths.length + pages.length === 0) return EVERY_PAGE;
  return { paths, pages: [...pages, ...more.map(({ id }) => id)] };
}

/**
 * Refuses a prepared preview whose pages are not the reviewed choice: a chosen new page is missing, a live page is
 * gone, or a page has edits nobody chose or saw. With `select` the server compares pages by their source while new code
 * waits in the preview, so a page that only the new code renders otherwise is no edit.
 */
async function checkPages(core: CoreCaller, request: OneRelease, prepared: string, set: PreparedSet): Promise<void> {
  const select = { folders: ['/'] };
  const changes = await core.channels.changes({ site: request.site, preview: prepared, select });
  const joining = new Set(changes.pages.filter((page) => page.change === 'new').map((page) => page.id));
  const missing = set.add.filter((page) => !joining.has(page));
  if (missing.length > 0)
    throw refusal(
      `The prepared preview lacks chosen pages: ${missing.join(', ')}.`,
      `${NOTHING_LIVE} ${previewAgain(request)}`,
    );
  if (changes.onlyLive.length > 0)
    throw refusal(
      `The prepared preview would take pages off live: ${named(changes.onlyLive)}.`,
      `${NOTHING_LIVE} ${previewAgain(request)}`,
    );
  const others = (changes.selected ?? []).filter((page) => !set.expected.includes(page.id));
  if (others.length === 0) return;
  throw refusal(
    `These pages have edits that you did not choose or that preview ${request.reviewed} did not show: ` +
      `${named(others)}.`,
    'New site code goes live with every live page as the sources have it, so their edits cannot wait.',
    NOTHING_LIVE,
    `To publish those edits too: ${previewAdvice(withPages(request.chosen, others), { withCode: true })}`,
    'Or undo them in content/ first.',
  );
}

/** Refuses pictures and files that nobody looked at. Answers what the prepared preview has. */
async function checkContent(core: CoreCaller, request: OneRelease, prepared: string): Promise<PreviewContent> {
  const { site, reviewed, content, pages } = request;
  const now = await previewContent(core, { site, preview: prepared }, pages);
  const changed = changedSince(content, now);
  if (changed.length > 0)
    throw refusal(
      `Pictures or files of these pages are not known to be those of preview ${reviewed} any more: ` +
        `${namedPages(changed)}. Somebody may have replaced one in Media since.`,
      `${NOTHING_LIVE} ${previewAgain(request)}`,
    );
  return now;
}

/**
 * Redirects that the reviewed preview did not show, as when the new code configures them: no other preview would show
 * them, so this is no refusal. A person is asked about them; a command line that agreed is told. False: the person
 * said no.
 */
async function agreeToRedirects(request: OneRelease, now: PreviewContent, io: ConnectIO): Promise<boolean> {
  const [asked, brought] = [request.content.redirects, now.redirects].map((each) => each && redirectsText(each));
  if (now.redirects === null || asked === brought) return true;
  if (request.confirm !== null) return request.confirm(redirectsQuestion(now.redirects));
  io.err(`Redirects that the reviewed preview did not show go live when the server accepts them: ${brought}.`);
  return true;
}

const LOOK = `\`${C} site status\` shows the live release and the last operation of the site`;

function preparationFailed(answer: StepAnswer, request: OneRelease): ConnectRefused {
  const { code } = request.newCode;
  if (answer.outcome === 'unknown')
    return new OutcomeUnknown(
      [
        `The server did not say whether it prepared the pages on code ${code} (${answer.reason}): outcome unknown.`,
        'This command published nothing: preparing changes the preview only.',
        `${LOOK}. When that has finished: ${previewAgain(request)}`,
      ].join('\n'),
    );
  const next =
    answer.code === 'PUBLISH_PAGE_NOT_FOUND'
      ? 'Every live page must still be in its source: restore its file, or take the page off live first with ' +
        `\`${C} page unpublish <id> --latest-live\`.`
      : 'Solve what it says first.';
  const lead = `Preparing the pages on code ${code} did not succeed (${answer.reason}).`;
  return refusal(lead, NOTHING_LIVE, `${next} ${previewAgain(request)}`);
}

/** Steps 2 and 3 for one set of new pages; `from` is the preview this one replaces. */
async function prepare(core: CoreCaller, request: OneRelease, from: string, set: PreparedSet): Promise<string> {
  const { site, newCode } = request;
  const before = await core.sites.status({ site });
  if (before.preview?.site_release !== from)
    throw refusal(`The preview is no longer ${from}.`, `${NOTHING_LIVE} ${previewAgain(request)}`);
  const revision = newCode.commit ? { sourceRevision: newCode.commit } : {};
  const answer = await answerOf(() =>
    core.migration.prepare({ site, code: newCode.code, add: [...set.add], ...revision }),
  );
  if (answer.outcome !== 'succeeded' || !answer.siteRelease) throw preparationFailed(answer, request);
  await checkPair(core, request, answer.siteRelease);
  await checkPages(core, request, answer.siteRelease, set);
  return answer.siteRelease;
}

/** The prepared preview is the current one and still for the live release that was read before asking. */
async function checkPair(core: CoreCaller, request: OneRelease, prepared: string): Promise<void> {
  const { site, newCode } = request;
  const difference = preparedDifference(await core.sites.status({ site }), prepared, newCode);
  if (difference) throw refusal(`${difference}.`, `${NOTHING_LIVE} ${previewAgain(request)}`);
}

/**
 * The preview to release. First with every new page, so that a refusal leaves a preview that lacks nothing; new pages
 * that were not chosen then leave it in a second one.
 */
async function prepareChosen(core: CoreCaller, request: OneRelease, io: ConnectIO): Promise<string> {
  const { reviewed, pages, newPages, newCode } = request;
  const left = newPages.filter((page) => !pages.includes(page));
  const seen = newCode.built === null ? pages : pages.filter((page) => newCode.built?.includes(page));
  io.out(`Preparing every live page on code ${newCode.code}; live does not change yet…`);
  const complete = await prepare(core, request, reviewed, { add: newPages, expected: [...seen, ...left] });
  if (left.length === 0) return complete;
  const add = newPages.filter((page) => pages.includes(page));
  return prepare(core, request, complete, { add, expected: seen });
}

function releaseFailed(answer: StepAnswer, request: OneRelease, prepared: string): ConnectRefused {
  if (answer.outcome === 'unknown')
    return new OutcomeUnknown(
      [
        `The server did not say whether preview ${prepared} went live (${answer.reason}): outcome unknown.`,
        `Code and pages went live together, or not at all. ${LOOK}: look at it before you publish again.`,
        `When live has the new code and the pages, nothing is left to do. Otherwise: ${previewAgain(request)}`,
      ].join('\n'),
    );
  return refusal(`The release did not succeed (${answer.reason}).`, `${NOTHING_LIVE} ${previewAgain(request)}`);
}

function reportRelease(request: OneRelease, live: StepAnswer, io: ConnectIO): void {
  const { pages, newPages } = request;
  const what = pages.length === 0 ? 'Released the new code' : `Published ${pageCount(pages.length)} with the new code`;
  io.out(`${what}: live is release ${live.generation ?? '?'} (${live.siteRelease ?? '?'}).`);
  if (live.sitemapNote !== null) io.out(live.sitemapNote);
  for (const line of leftOutLines({ leftOutLanguages: live.leftOutLanguages }, 'all')) io.out(line);
  const left = newPages.filter((page) => !pages.includes(page));
  if (left.length > 0) io.out(`Not published: ${left.join(', ')} (not chosen).`);
  io.out(`\`${C} release rollback\` takes back the code and the pages together.`);
  io.out(`The next change needs a new \`${C} preview\`.`);
  if (live.refreshPending)
    io.out(`The cache refresh is still running; \`${C} operation recover\` on the server finishes it.`);
}

/** Step 5. The release stands whatever happens here, so a failure is a note. */
async function refreshPreview(core: CoreCaller, request: OneRelease, prepared: string, io: ConnectIO): Promise<void> {
  try {
    const asked = await core.channels.preview({ site: request.site, pages: null, expect: { preview: prepared } });
    const operation = await waitForCommit(core, asked);
    const result = operation.result as { siteRelease?: string | null } | undefined;
    if (operation.state !== 'succeeded' || !result?.siteRelease)
      throw new Error(operation.error ? `${operation.error.code}: ${operation.error.message}` : operation.state);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    io.err(`The release is live, but the preview was not built again (${reason}): run \`${C} preview\`.`);
  }
}

/**
 * Makes the chosen pages and the new code live as one release; null: a person said no to what the preparation showed.
 * Throws ConnectRefused when nothing went live, and OutcomeUnknown when the server did not say.
 */
export async function publishOneRelease(
  core: CoreCaller,
  request: OneRelease,
  io: ConnectIO,
): Promise<LiveRelease | null> {
  const { site, newCode } = request;
  await checkSources(core, request);
  const prepared = await prepareChosen(core, request, io);
  if (!(await agreeToRedirects(request, await checkContent(core, request, prepared), io))) {
    io.out(`Nothing was published. ${NOTHING_LIVE} ${previewAgain(request)}`);
    return null;
  }
  await checkPair(core, request, prepared);
  const answer = await answerOf(() =>
    core.migration.commit({ site, expect: { preview: prepared, code: newCode.code } }),
  );
  if (answer.outcome !== 'succeeded') throw releaseFailed(answer, request, prepared);
  reportRelease(request, answer, io);
  if (answer.redirectsNote !== null) io.err(`The new redirects were not taken as they are: ${answer.redirectsNote}`);
  await refreshPreview(core, request, prepared, io);
  const { siteRelease, generation, leftOutLanguages, sitemap } = answer;
  return { siteRelease, generation, leftOutLanguages, sitemap };
}

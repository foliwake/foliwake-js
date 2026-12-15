// `foliwake publish` with new site code: the code and the pages go live as one release, which one
// `foliwake release rollback` undoes. The server's whole-site migration does it:
//   1. the sources still select the snapshots the reviewed preview was built from;
//   2. `migration.prepare` rebuilds every live page, and the chosen new pages, on the new code as the preview;
//   3. that preview holds the reviewed content on the reviewed code, and changes no page that was not chosen;
//   4. `migration.commit` makes exactly that pair live;
//   5. the preview is built again on the code that is live now. Until then it counts as new code that waits for its
//      release as soon as live goes back to the old code, and such a preview takes no new pages.
// Live changes in step 4 only, in one write; a stop before it leaves live as it was, one after it changes no page.
import type { CoreCaller, SiteStatus } from './core-types.js';
import { ConnectRefused, type ConnectIO } from './connect.js';
import { NOTHING_LIVE, type NewCode, type SourceInputs, pageCount } from './publish-code.js';
import { COMMAND } from './settings.js';
import { type StepAnswer, answerOf } from './step-answer.js';
import { waitForCommit } from './remote/wait-slices.js';

const C = COMMAND;
const PREVIEW_AGAIN = `Run \`${C} preview\` again and review it.`;

/** The reviewed preview with its code, and the pages chosen from it. */
export interface OneRelease {
  site: string;
  reviewed: string;
  newCode: NewCode;
  /** The chosen pages the preview changes. */
  pages: string[];
  /** Every page of the preview that is not on live, chosen or not. */
  newPages: string[];
  /** Called with each preview this builds, to remember it as the folder's last one. */
  onPreview: (siteRelease: string) => Promise<void>;
}

export interface LiveRelease {
  siteRelease: string | null;
  generation: number | null;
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
    `${NOTHING_LIVE} ${PREVIEW_AGAIN}`,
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

/**
 * Refuses a prepared preview with edits nobody chose or saw. With `select` the server compares pages by their source
 * while new code waits in the preview, so a page that only the new code renders otherwise is no edit.
 */
async function refuseOtherEdits(
  core: CoreCaller,
  request: OneRelease,
  prepared: string,
  expected: readonly string[],
): Promise<void> {
  const select = { folders: ['/'] };
  const { selected = [] } = await core.channels.changes({ site: request.site, preview: prepared, select });
  const others = selected.filter((page) => !expected.includes(page.id));
  if (others.length === 0) return;
  throw refusal(
    `These pages have edits that you did not choose or that preview ${request.reviewed} did not show: ` +
      `${others.map(({ id, path }) => `${id} (${path})`).join(', ')}.`,
    'New site code goes live with every live page as the preview has it, so their edits cannot wait.',
    NOTHING_LIVE,
    `Review preview ${prepared}, then publish everything with \`${C} publish --with-code\`; or undo those edits ` +
      `in content/ and run \`${C} preview\`.`,
  );
}

function preparationFailed(answer: StepAnswer, code: string): ConnectRefused {
  const lines = [`Preparing the pages on code ${code} did not succeed (${answer.reason}).`, NOTHING_LIVE];
  if (answer.code === 'PUBLISH_PAGE_NOT_FOUND')
    lines.push(
      'Every live page must still be in its source: restore its file, or take the page off live first with ' +
        `\`${C} page unpublish <id> --latest-live\`.`,
    );
  return refusal(...lines);
}

/** Steps 2 and 3 for one set of new pages; `from` is the preview this one replaces. */
async function prepare(
  core: CoreCaller,
  request: OneRelease,
  { from, add, expected }: { from: string; add: readonly string[]; expected: readonly string[] },
): Promise<string> {
  const { site, newCode } = request;
  const before = await core.sites.status({ site });
  if (before.preview?.site_release !== from)
    throw refusal(`The preview is no longer ${from}.`, `${NOTHING_LIVE} ${PREVIEW_AGAIN}`);
  const answer = await answerOf(core, { site, kind: 'preview', code: newCode.code, before }, () =>
    core.migration.prepare({
      site,
      code: newCode.code,
      add: [...add],
      ...(newCode.commit ? { sourceRevision: newCode.commit } : {}),
    }),
  );
  if (answer.outcome !== 'succeeded' || !answer.siteRelease) throw preparationFailed(answer, newCode.code);
  const prepared = answer.siteRelease;
  await request.onPreview(prepared);
  const difference = preparedDifference(await core.sites.status({ site }), prepared, newCode);
  if (difference) throw refusal(`${difference}.`, `${NOTHING_LIVE} ${PREVIEW_AGAIN}`);
  await refuseOtherEdits(core, request, prepared, expected);
  return prepared;
}

/**
 * The preview to release. First with every new page, so that a refusal leaves a preview that lacks nothing; new pages
 * that were not chosen then leave it in a second one.
 */
async function prepareChosen(core: CoreCaller, request: OneRelease, io: ConnectIO): Promise<string> {
  const { reviewed, pages, newPages, newCode } = request;
  const left = newPages.filter((page) => !pages.includes(page));
  const seen = newCode.built === null ? pages : pages.filter((page) => newCode.built?.includes(page));
  io.out(`Preparing every live page on code ${request.newCode.code}; live does not change yet…`);
  const complete = await prepare(core, request, { from: reviewed, add: newPages, expected: [...seen, ...left] });
  if (left.length === 0) return complete;
  const add = newPages.filter((page) => pages.includes(page));
  return prepare(core, request, { from: complete, add, expected: seen });
}

function releaseFailed(answer: StepAnswer, prepared: string): ConnectRefused {
  if (answer.outcome === 'unknown')
    return refusal(
      `The server did not say whether preview ${prepared} went live (${answer.reason}).`,
      `Look at \`${C} site status\` before you publish again: code and pages went live together, or not at all.`,
    );
  const next =
    answer.code === 'PUBLISH_SUPERSEDED' || answer.code === 'PUBLISH_PREVIEW_CHANGED'
      ? PREVIEW_AGAIN
      : `Once that is solved, run \`${C} publish --with-code\` again.`;
  return refusal(`The release did not succeed (${answer.reason}).`, `${NOTHING_LIVE} ${next}`);
}

function reportRelease(request: OneRelease, live: StepAnswer, io: ConnectIO): void {
  const { pages, newPages } = request;
  const what =
    pages.length === 0 ? 'Released the new code' : `Published ${pageCount(pages.length)} with the new code`;
  io.out(`${what}: live is release ${live.generation ?? '?'} (${live.siteRelease ?? '?'}).`);
  const left = newPages.filter((page) => !pages.includes(page));
  if (left.length > 0)
    io.out(`Not published: ${left.join(', ')} (not chosen).`);
  io.out(`\`${C} release rollback\` takes back the code and the pages together.`);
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
    await request.onPreview(result.siteRelease);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    io.err(`The release is live, but the preview was not built again (${reason}): run \`${C} preview\`.`);
  }
}

/** Makes the chosen pages and the new code live as one release; throws ConnectRefused when live did not change. */
export async function publishOneRelease(core: CoreCaller, request: OneRelease, io: ConnectIO): Promise<LiveRelease> {
  const { site, newCode } = request;
  await checkSources(core, request);
  const prepared = await prepareChosen(core, request, io);
  const before = await core.sites.status({ site });
  const answer = await answerOf(core, { site, kind: 'site_migration', code: newCode.code, before }, () =>
    core.migration.commit({ site, expect: { preview: prepared, code: newCode.code } }),
  );
  if (answer.outcome !== 'succeeded') throw releaseFailed(answer, prepared);
  reportRelease(request, answer, io);
  await refreshPreview(core, request, prepared, io);
  return { siteRelease: answer.siteRelease, generation: answer.generation };
}

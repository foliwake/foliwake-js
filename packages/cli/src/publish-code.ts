// `foliwake publish` of a preview that `foliwake preview` built with new site code (`preview --code`: the
// preview release records `prepared_for_code`). The server publishes the pages of such a preview only once
// that code is live, and a code release makes the reviewed preview itself unpublishable (its pages were
// recorded with the old live code). So publishing it "with its code" is three steps:
//   0. check that the sources still select the snapshots the preview was built from;
//   1. release the reviewed code (code.release, expecting the live release seen before asking);
//   2. rebuild the preview from the same source snapshots, now on that live code (no new push);
//   3. publish the chosen pages of the rebuilt preview.
// Live then holds exactly the reviewed pair: the reviewed content on the reviewed code. Each step is checked;
// a stop after step 1 says that the code is live but the pages are not, with the commands to finish or undo.
import type { CoreCaller, Operation, SiteStatus } from './core-types.js';
import { COMMAND } from './settings.js';
import { ConnectRefused, type ConnectIO } from './connect.js';

const C = COMMAND;
const WAIT_MS = 10 * 60 * 1000;

type PreviewVersion = NonNullable<SiteStatus['previewVersion']>;
type SourceInputs = PreviewVersion['inputs'];

/** New site code waiting in the reviewed preview, and the live release it would replace. */
export interface NewCode {
  /** The code release the preview was prepared for (cd_…). */
  code: string;
  /** The commit it was prepared from, when this folder's last preview made it. */
  commit: string | null;
  /** The live release and its code, as read before asking. */
  live: { siteRelease: string; code: string };
  /** The source snapshots the reviewed preview was built from. */
  inputs: SourceInputs;
}

/** The new code of the reviewed preview `reviewed`, or null when publishing it needs no code release. */
export function newCodeOf(status: SiteStatus, reviewed: string, commit: string | null): NewCode | null {
  const version = status.previewVersion;
  if (!version || version.site_release !== reviewed) return null;
  const code = version.prepared_for_code;
  if (!code || !status.live || code === status.live.code_release) return null;
  return {
    code,
    commit,
    live: { siteRelease: status.live.site_release, code: status.live.code_release },
    inputs: version.inputs,
  };
}

/** 1 page, 2 pages. */
export const pageCount = (count: number): string => `${count} page${count === 1 ? '' : 's'}`;

/** What `publish` does about new code: ask in the terminal, release it without asking, or refuse. */
export type CodeChoice = 'ask' | 'release' | { refused: string };

export function codeChoice(
  newCode: NewCode,
  { yes, withCode, terminal }: { yes: boolean; withCode: boolean; terminal: boolean },
): CodeChoice {
  if (yes && withCode) return 'release';
  if (yes) return { refused: yesWithoutCode(newCode) };
  if (terminal) return 'ask';
  return {
    refused:
      `Not a terminal: pass --yes --with-code to release the new site code ${newCode.code} together with the ` +
      'pages without being asked. Nothing was published.',
  };
}

function yesWithoutCode(newCode: NewCode): string {
  return (
    `This preview has new site code ${newCode.code}; --yes alone never releases code. ` +
    `Pass --yes --with-code to release it together with the pages. Nothing was published.`
  );
}

/** The one question of `publish` when the preview has new code. */
export function codeQuestion(pages: number): string {
  const what =
    pages === 0 ? 'Release it (it changes no page content)?' : `Release it together with ${pageCount(pages)}?`;
  return `The preview has new site code (styles, scripts, blocks). ${what} It changes every page of the live site.`;
}

/** The line under the page list that names the code. */
export function codeLine(newCode: NewCode): string {
  const commit = newCode.commit ? ` (commit ${newCode.commit.slice(0, 7)})` : '';
  return `  code     ${newCode.code}${commit}: new site code; live runs ${newCode.live.code}`;
}

/** The commands that do it by hand, printed when the author answers no. */
export function byHandLines(newCode: NewCode): string[] {
  return [
    'To do it by hand:',
    `  ${C} code release ${newCode.code} --expect ${newCode.live.siteRelease}   # live code; pages stay as they are`,
    `  ${C} preview   # then review it, and \`${C} publish\``,
  ];
}

/** What a refused publication tells the author to do next, from the refusal's code and message. */
export function refusalAdvice(error: { code: string; message: string } | null | undefined): string | null {
  if (!error) return null;
  const preparedFor = /prepared for code (cd_[0-9a-f]+)/.exec(error.message)?.[1];
  if (error.code === 'PUBLISH_PREVIEW_CHANGED' && preparedFor)
    return (
      `The preview has new site code ${preparedFor} that is not live: run \`${C} publish\` in a terminal to ` +
      `release it together with the pages, or \`${C} publish --yes --with-code\`.`
    );
  if (error.code === 'PUBLISH_CODE_CHANGED')
    return `Live code changed since this preview: run \`${C} preview\` again, review it, then publish.`;
  if (error.code === 'PUBLISH_PREVIEW_CHANGED')
    return `The preview changed since your last \`${C} preview\`; run it again.`;
  return null;
}

/** The publication of the reviewed pair, step by step; `pages` are the pages chosen from the reviewed preview. */
export interface PairRequest {
  site: string;
  reviewed: string;
  newCode: NewCode;
  pages: string[];
  /** The paths given to `publish`, repeated in the command that finishes a stopped publication. */
  paths: string[];
  /** Called with the rebuilt preview, before its pages are published (to remember it as the last preview). */
  onRebuilt?: (siteRelease: string) => Promise<void>;
}

export interface PairOutcome {
  exit: number;
  /** True once the code release succeeded. */
  released: boolean;
  /** The rebuilt preview, once it exists. */
  rebuilt: string | null;
  /** The publication of the pages, when it was requested. */
  operation: Operation | null;
}

/** A stop after the code went live: the reason, and the preview to finish from (null: none was rebuilt). */
class StoppedAfterRelease extends Error {
  constructor(
    message: string,
    readonly rebuilt: string | null,
  ) {
    super(message);
  }
}

async function waitFor(core: CoreCaller, operation: Operation): Promise<Operation> {
  const { waitInSlices } = await import('./remote/wait-slices.js');
  return waitInSlices(
    (sliceMs) => core.operations.wait({ site: operation.site, id: operation.id, until: 'commit', timeoutMs: sliceMs }),
    { until: 'commit', timeoutMs: WAIT_MS },
  );
}

const failureText = (operation: Operation): string =>
  `${operation.state}${operation.error ? `: ${operation.error.code}: ${operation.error.message}` : ''}`;

/**
 * Before anything changes: the sources still select the snapshots the reviewed preview was built from, so the
 * rebuilt preview (step 2) reads the reviewed content. Refused otherwise, with nothing released.
 */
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

async function checkSources(core: CoreCaller, request: PairRequest): Promise<void> {
  const { sources } = await core.sources.list({ site: request.site });
  const selected = sources.map((source) => ({ id: source.id, snapshot: source.selected?.snapshot ?? null }));
  const moved = sourcesMoved(selected, request.newCode.inputs);
  if (moved)
    throw new ConnectRefused(
      `The pages of preview ${request.reviewed} changed on the server since it was built (${moved}): ` +
        `run \`${C} preview\` again and review it. Nothing was released or published.`,
    );
}

/** Step 1: the reviewed code goes live, refused when live moved since it was read. */
async function releaseCode(core: CoreCaller, request: PairRequest, io: ConnectIO): Promise<void> {
  const { newCode } = request;
  io.out(`Releasing code ${newCode.code} as live code…`);
  const requested = await core.code.release({
    site: request.site,
    code: newCode.code,
    expect: { live: newCode.live.siteRelease },
    ...(newCode.commit ? { sourceRevision: newCode.commit } : {}),
  });
  const operation = await waitFor(core, requested);
  if (operation.state === 'succeeded') return;
  throw new ConnectRefused(
    `Releasing code ${newCode.code} did not succeed (${failureText(operation)}). ` +
      'Live is unchanged: neither the code nor the pages were released.',
  );
}

/** Step 2: the preview again, from the same source snapshots, on the code that is live now. */
async function rebuildPreview(core: CoreCaller, request: PairRequest, io: ConnectIO): Promise<string> {
  io.out('Rebuilding the reviewed preview on the released code…');
  const requested = await core.channels.preview({
    site: request.site,
    pages: null,
    expect: { preview: request.reviewed },
  });
  const operation = await waitFor(core, requested);
  const siteRelease = (operation.result as { siteRelease?: string | null } | undefined)?.siteRelease ?? null;
  if (operation.state !== 'succeeded' || !siteRelease)
    throw new StoppedAfterRelease(`rebuilding the preview did not succeed (${failureText(operation)})`, null);
  return siteRelease;
}

const sameInputs = (a: SourceInputs, b: SourceInputs): boolean => {
  const sources = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...sources].every((source) => a?.[source]?.snapshot === b?.[source]?.snapshot);
};

/** Why the rebuilt preview is not the reviewed pair, or null when it is. */
export function rebuiltDifference(version: PreviewVersion | null, rebuilt: string, newCode: NewCode): string | null {
  if (version?.site_release !== rebuilt) return `the current preview is no longer ${rebuilt}`;
  if (version.code_release !== newCode.code) return `the rebuilt preview has code ${version.code_release}`;
  if (version.prepared_for_code) return `the rebuilt preview was prepared for code ${version.prepared_for_code}`;
  if (!sameInputs(version.inputs, newCode.inputs))
    return 'the rebuilt preview was built from other source snapshots than the reviewed one';
  return null;
}

/** Step 2, checked: the rebuilt preview holds the reviewed content on the reviewed code, and every chosen page. */
async function checkRebuilt(core: CoreCaller, request: PairRequest, rebuilt: string): Promise<void> {
  const status = await core.sites.status({ site: request.site });
  const difference = rebuiltDifference(status.previewVersion, rebuilt, request.newCode);
  if (difference) throw new StoppedAfterRelease(difference, rebuilt);
  const changes = await core.channels.changes({ site: request.site, preview: rebuilt });
  const changed = new Set(changes.pages.map((page) => page.id));
  const missing = request.pages.filter((page) => !changed.has(page));
  if (missing.length > 0)
    throw new StoppedAfterRelease(`the rebuilt preview does not change ${missing.join(', ')}`, rebuilt);
}

/** Step 3: the chosen pages of the rebuilt preview go live. */
async function publishPages(core: CoreCaller, request: PairRequest, rebuilt: string): Promise<Operation> {
  const requested = await core.channels.publish({
    site: request.site,
    pages: request.pages,
    expect: { preview: rebuilt },
  });
  const operation = await waitFor(core, requested);
  if (operation.state !== 'succeeded')
    throw new StoppedAfterRelease(`publishing them did not succeed (${failureText(operation)})`, rebuilt);
  return operation;
}

/** How to finish or undo a publication that stopped after its code went live. */
function stoppedLines(request: PairRequest, stop: StoppedAfterRelease): string[] {
  const { newCode } = request;
  const paths = request.paths.length > 0 ? ` ${request.paths.join(' ')}` : '';
  const finish = stop.rebuilt
    ? `\`${C} publish --expect ${stop.rebuilt}${paths}\``
    : `\`${C} preview\`, review it, then \`${C} publish${paths}\``;
  return [
    `Code ${newCode.code} is live now, but the pages were not published: ${stop.message}.`,
    `Finish with ${finish},`,
    `or roll the code back with \`${C} code rollback ${newCode.live.code} --latest-live\`.`,
  ];
}

function liveLine(operation: Operation, pages: number): string {
  const result = operation.result as { siteRelease?: string | null; generation?: number | null } | undefined;
  const release = `release ${result?.generation ?? '?'} (${result?.siteRelease ?? '?'})`;
  return `Published ${pageCount(pages)} with the new code: live is ${release}.`;
}

/** The three steps; a refusal before the code release goes to the caller, a stop after it is reported here. */
export async function publishPair(core: CoreCaller, request: PairRequest, io: ConnectIO): Promise<PairOutcome> {
  await checkSources(core, request);
  await releaseCode(core, request, io);
  let rebuilt: string | null = null;
  try {
    rebuilt = await rebuildPreview(core, request, io);
    await request.onRebuilt?.(rebuilt);
    await checkRebuilt(core, request, rebuilt);
    if (request.pages.length === 0) {
      io.out(`Released the new code; preview ${rebuilt} now shows it as live does.`);
      return { exit: 0, released: true, rebuilt, operation: null };
    }
    const operation = await publishPages(core, request, rebuilt);
    io.out(liveLine(operation, request.pages.length));
    return { exit: 0, released: true, rebuilt, operation };
  } catch (error) {
    const stop = error instanceof StoppedAfterRelease ? error : new StoppedAfterRelease(reasonOf(error), rebuilt);
    for (const line of stoppedLines(request, stop)) io.err(line);
    return { exit: 1, released: true, rebuilt: stop.rebuilt, operation: null };
  }
}

/** A thrown refusal or core error after the code release, as one clause. */
function reasonOf(error: unknown): string {
  const coreError = (error as { coreError?: { code: string; message: string } }).coreError;
  if (coreError) return `${coreError.code}: ${coreError.message}`;
  return error instanceof Error ? error.message : String(error);
}

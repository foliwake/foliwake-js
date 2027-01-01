// `foliwake preview` in a project folder linked to a site (`.foliwake/connection.json`,
// written by `site create` / `site link`): sends the folder's pages and its last commit's
// code to the server and rebuilds the site's preview there.
// Pages may be uncommitted (they are content); code must be committed.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { CoreCaller, Operation, SiteStatus } from './core-types.js';
import { COMMAND } from './settings.js';
import { ConnectRefused, type ConnectIO, projectCommit, signedInTo } from './connect.js';
import {
  checkPlainPreview,
  checkPreview,
  readTablesForCode,
  readingLine,
  redirectsWaitLine,
  syncedSnapshot,
  unreadLine,
} from './new-code-tables.js';
import { newCodeOf } from './publish-code.js';
import { unknownKinds } from './files/data-paths.js';
import type { FolderScan, SkippedPath } from './files/folder-scan.js';
import { type Problem, problemOf } from './lib/problems.js';
import {
  type FilesTarget,
  type PushFile,
  contentPush,
  contentTables,
  contentScan,
  kindsNotKnownLine,
  olderEngineRefusal,
  requirePage,
  settleKinds,
  skippedLines,
} from './project-files.js';
import { operationProblemLines, operationProblems } from './render/operation-problems.js';
import { type LeftOutLanguages, leftOutIn, leftOutLines } from './render/left-out-languages.js';
import { type SitemapReport, sitemapIn, sitemapLine } from './render/sitemap.js';
import { refresh, tableWarning } from './redirects/preview.js';
import { type TableReport, resultOf } from './redirects/review.js';

const C = COMMAND;
const CONTENT = 'content';
const WAIT_MS = 10 * 60 * 1000;

export interface Connection {
  server: string;
  site: string;
  org: string;
}

export interface LastPreview {
  server: string;
  site: string;
  siteRelease: string;
  commit: string | null;
  at: string;
}

export const connectionFile = (cwd: string): string => path.join(cwd, '.foliwake', 'connection.json');
export const lastPreviewFile = (cwd: string): string => path.join(cwd, '.foliwake', 'last-preview.json');

export async function readConnection(cwd: string): Promise<Connection | null> {
  try {
    const raw = JSON.parse(await readFile(connectionFile(cwd), 'utf8')) as Partial<Connection>;
    return typeof raw.server === 'string' && typeof raw.site === 'string' && typeof raw.org === 'string'
      ? { server: raw.server, site: raw.site, org: raw.org }
      : null;
  } catch {
    return null;
  }
}

async function waitFor(core: CoreCaller, operation: Operation): Promise<Operation> {
  const { waitInSlices } = await import('./remote/wait-slices.js');
  return waitInSlices(
    (sliceMs) => core.operations.wait({ site: operation.site, id: operation.id, until: 'commit', timeoutMs: sliceMs }),
    { until: 'commit', timeoutMs: WAIT_MS },
  );
}

/** A selected preview reads only server inputs. A local path supplies just its page ID. */
export async function previewRedirects(cwd: string, paths: string[], ids: string[], io: ConnectIO) {
  const { pagesOf } = await import('./project-publish.js');
  const connection = await readConnection(cwd);
  if (!connection) throw new ConnectRefused('Link this folder to a site before refreshing redirects.');
  const files = paths.length ? await pagesOf(cwd, paths) : [];
  if (paths.length && !files.length) throw new ConnectRefused('The named paths have no pages.');
  const pages = [...new Set([...ids, ...files.map((file) => file.id)])];
  const { server, site } = connection;
  const { core } = await signedInTo({ server, env: process.env }, io);
  const outcome = await refresh(core, site, pages, io, waitFor);
  // A refused table can still advance the preview. Keep publish pinned to the release just shown.
  if (outcome.siteRelease) {
    await saveLastPreview(cwd, {
      server,
      site,
      siteRelease: outcome.siteRelease,
      commit: null,
      at: new Date().toISOString(),
    });
  }
  return outcome;
}

/** Remembers the preview `publish` takes when it is given none. */
export async function saveLastPreview(cwd: string, last: LastPreview): Promise<void> {
  await mkdir(path.dirname(lastPreviewFile(cwd)), { recursive: true });
  await writeFile(lastPreviewFile(cwd), `${JSON.stringify(last, null, 2)}\n`);
}

/**
 * How to publish the preview just built. With new site code (its code is not live), publishing also releases
 * that code; `publish` asks for both, so no `--expect` command is offered that the server would refuse. Code that a
 * migration prepared waits in the preview, and its pages can also go live without it.
 */
export function publishAdvice(status: SiteStatus, siteRelease: string, commit: string): string[] {
  const newCode = newCodeOf(status, siteRelease, commit);
  if (!newCode)
    return [
      `Review it, then publish all changed pages with \`${C} publish\`, or some pages with ` +
        `\`${C} publish ${CONTENT}/<file>.md\` (files and folders of ${CONTENT}/). The admin can publish it too.`,
    ];
  const code = `${newCode.code}, commit ${commit.slice(0, 7)}`;
  if (newCode.waiting)
    return [
      `New site code (${code}) waits in this preview for its release.`,
      `\`${C} publish --with-code\` releases it together with the pages and changes every page of the site ` +
        `(in scripts with --yes). \`${C} publish\` publishes the pages alone, on the live code, and the new code ` +
        'goes on waiting.',
    ];
  return [
    `This preview uses new site code (${code}). Publishing it also releases that code, which changes every page of ` +
      'the site.',
    `Publish both with \`${C} publish\` (it asks first), or in scripts \`${C} publish --yes --with-code\`.`,
  ];
}

/**
 * The kinds of files the server has limits for on this site. Servers with file limits name them in the status; the
 * contract this CLI is built with does not have the field yet.
 */
function servedKinds(status: SiteStatus): string[] {
  const { files } = status as SiteStatus & { files?: { limits?: Record<string, unknown> } | null };
  return Object.keys(files?.limits ?? {});
}

/** A step that the server ended without success: its operation says why, page by page. */
class StepFailed extends ConnectRefused {
  constructor(
    message: string,
    readonly operation: Operation,
  ) {
    super(message);
  }
}

const failure = (what: string, operation: Operation): ConnectRefused =>
  new StepFailed(
    `${what} did not succeed ` +
      `(${operation.state}${operation.error ? `: ${operation.error.code}: ${operation.error.message}` : ''}).`,
    operation,
  );

/** What `preview` answers; `--json` prints it without `exit` (README, "Data files and pointers in preview"). */
export interface PreviewOutcome {
  redirects?: TableReport;
  /** The pages that the server reports as left out of the links between languages; absent: none, or it says nothing. */
  leftOutLanguages?: LeftOutLanguages;
  /** What the server says of the sitemap with this preview live, as the text prints it; absent: it says nothing. */
  sitemap?: SitemapReport;
  exit: number;
  siteRelease: string | null;
  previewUrl: string | null;
  /** Every path of content/ that was left out; also when the preview was refused later. */
  notSent: SkippedPath[];
  /** Kinds of data files of the server that this CLI does not know, when a file was left out for its type. */
  unknownKinds: string[];
  /** The problems the server found, or the one that stopped the preview here (`PREVIEW_REFUSED`). */
  problems: Problem[];
}

/** One preview of a linked folder: the site, the caller and what was found so far. */
interface PreviewRun {
  core: CoreCaller;
  site: string;
  io: ConnectIO;
  outcome: PreviewOutcome;
}

interface Commit {
  bundle: string;
  commit: string;
}

async function committedCode(cwd: string, env: NodeJS.ProcessEnv): Promise<Commit> {
  const commit = await projectCommit(cwd, env, { codeOnly: true });
  if ('none' in commit) throw new ConnectRefused(`The code is not sent: ${commit.none}.`);
  if (commit.dirty)
    throw new ConnectRefused(
      'The code has uncommitted changes (components/, scripts/, styles/ or other files outside content/): commit ' +
        'them, then preview again. Pages in content/ may stay uncommitted.',
    );
  return commit;
}

/** Reads content/, names every path left out, and refuses a folder without a page. Asks nothing of the server. */
async function localContent(cwd: string, io: ConnectIO, outcome: PreviewOutcome): Promise<FolderScan> {
  const scan = await contentScan(cwd);
  outcome.notSent = [...scan.skipped];
  for (const line of skippedLines(scan.skipped)) io.err(line);
  requirePage(scan);
  return scan;
}

/** Names the kinds of data files that only the server knows, when a file was left out for its type. */
async function reportUnknownKinds(run: PreviewRun, { skipped }: FolderScan): Promise<void> {
  if (!skipped.some((each) => each.reason === 'type')) return;
  const status = await optional(() => run.core.sites.status({ site: run.site }), KINDS, run);
  if (!status) return;
  run.outcome.unknownKinds = unknownKinds(servedKinds(status));
  if (run.outcome.unknownKinds.length > 0) run.io.err(kindsNotKnownLine(run.outcome.unknownKinds));
}

/** What a preview sends: content/, to the site's source, with the tables that the code sent with it names. */
interface ContentToSend {
  scan: FolderScan;
  target: FilesTarget;
  source: { id: string; snapshot: string | null };
  tables: readonly string[];
}

/** Sends content/ to the source of the site and waits until the server has read it. */
async function sendContent(run: PreviewRun, { scan, target, source, tables }: ContentToSend): Promise<Operation> {
  const { core, site, io } = run;
  // Before anything is stored or pushed, so that a refusal of either does not hide it.
  await reportUnknownKinds(run, scan);
  run.outcome.notSent.push(...(await settleKinds(scan, target, io)));
  const { files } = await contentPush(scan, target, io, tables);
  io.out(`Sending ${files.length} file(s) of ${CONTENT}/ to ${site} on ${target.origin}…`);
  const push = () => core.sources.push({ site, source: source.id, files, expect: { selected: source.snapshot } });
  const synced = await waitFor(core, await pushWhileBusy(push, files, target.origin, io));
  if (synced.state !== 'succeeded') throw failure('Reading the pages', synced);
  return synced;
}

type Built = NonNullable<ReturnType<typeof resultOf>> & { siteRelease: string };

/** A preview that the server built: its operation and its result, which names the release. */
interface BuiltPreview {
  operation: Operation;
  result: Built;
}

async function buildPreview(
  { core, site, io, outcome }: PreviewRun,
  commit: Commit,
  previous: string | null,
): Promise<BuiltPreview> {
  const expect = { preview: previous };
  const code = { bundle: commit.bundle, commit: commit.commit };
  const operation = await waitFor(core, await core.channels.preview({ site, pages: null, expect, code }));
  const result = resultOf(operation);
  if (result?.redirects) {
    outcome.redirects = result.redirects;
    tableWarning(result.redirects, io);
  }
  if (operation.state !== 'succeeded' || !result?.siteRelease) throw failure('The preview', operation);
  return { operation, result: result as Built };
}

interface PushedTables {
  source: string;
  tables: readonly string[];
  snapshot: string;
  attempt: number | null;
}

/** Only the first build can prepare this folder's commit for a sync. Never adopt a later preview as our own. */
async function withCodeTables(run: PreviewRun, commit: Commit, pushed: PushedTables, first: BuiltPreview) {
  const { core, site, io, outcome } = run;
  const { source, tables, snapshot } = pushed;
  const release = first.result.siteRelease;
  const status = await core.sites.status({ site });
  checkPreview(status, release, source, snapshot);
  const newCode = newCodeOf(status, release, commit.commit);
  if (!newCode) return { built: first, status };

  io.out(readingLine(tables));
  const read = await readTablesForCode(core, { site, source, code: newCode.code, pushed: pushed.attempt }, waitFor);
  if ('reason' in read) {
    const message = unreadLine(tables, read.reason);
    io.err(message);
    outcome.problems.push(problemOf({ code: 'PREVIEW_TABLES_UNREAD', severity: 'warning', message }));
  }
  const expected = 'snapshot' in read ? read.snapshot : snapshot;
  let built = first;
  if (expected !== snapshot) {
    io.out('Building the preview again on what the server read…');
    built = await buildPreview(run, commit, release);
  }
  const final = await core.sites.status({ site });
  checkPreview(final, built.result.siteRelease, source, expected);
  return { built, status: final };
}

async function buildProject(run: PreviewRun, commit: Commit, content: ContentToSend, previous: string | null) {
  const synced = await sendContent(run, content);
  const { source, tables } = content;
  const pushed = tables.length ? syncedSnapshot(synced, source.id) : null;
  run.io.out(`Building the preview with code ${commit.commit.slice(0, 7)}…`);
  const first = await buildPreview(run, commit, previous);
  if (pushed) return withCodeTables(run, commit, { source: source.id, tables, ...pushed }, first);
  const status = await optional(() => run.core.sites.status({ site: run.site }), ADVICE, run);
  if (status) checkPlainPreview(status, first.result.siteRelease, source.id, synced);
  return { built: first, status };
}

/** Says what the server found in the preview it built; its release. */
function reportBuilt({ io, outcome }: PreviewRun, { operation: previewed, result }: BuiltPreview): string {
  outcome.problems.push(...operationProblems(previewed));
  for (const line of operationProblemLines(previewed)) io.err(line);
  if (result.message) io.out(result.message);
  const sitemap = sitemapLine(result, result.message);
  if (sitemap) io.out(sitemap);
  const sitemapReport = sitemapIn(result);
  if (sitemapReport) outcome.sitemap = sitemapReport;
  const leftOut = leftOutIn(result);
  if (leftOut) outcome.leftOutLanguages = leftOut;
  for (const line of leftOutLines(result, 'all')) io.out(line);
  return result.siteRelease;
}

const KINDS = 'The kinds of data files of this server';
const ADDRESS = 'The preview is built, but its address';
const ADVICE = 'The preview is built, but how to publish it';

/** A request whose answer only helps the reader: the preview does not need it, so a failure is a warning. */
async function optional<T>(request: () => Promise<T>, what: string, { io, outcome }: PreviewRun): Promise<T | null> {
  try {
    return await request();
  } catch (error) {
    const coreError = coreErrorOf(error);
    if (!coreError) throw error;
    const message = `${what} could not be read (${coreError.code}: ${coreError.message}).`;
    io.err(message);
    outcome.problems.push(problemOf({ code: 'PREVIEW_DETAILS_UNKNOWN', severity: 'warning', message }));
    return null;
  }
}

/** The preview that is ready: its release, the commit of its code, and the redirect tables that commit names. */
interface ReadyPreview {
  status: SiteStatus | null;
  siteRelease: string;
  commit: string;
  redirectTables: readonly string[];
}

/** Prints the address of the preview and how to publish it. */
async function reportPreview(
  run: PreviewRun,
  { siteRelease, commit, redirectTables, status }: ReadyPreview,
): Promise<void> {
  const { core, site, io, outcome } = run;
  Object.assign(outcome, { exit: 0, siteRelease });
  const listed = await optional(() => core.sites.list(), ADDRESS, run);
  const url = listed?.sites.find((candidate) => candidate.id === site)?.previewUrl;
  outcome.previewUrl = url && url !== '-' ? url : null;
  io.out(`Preview ${siteRelease} is ready${outcome.previewUrl ? `: ${outcome.previewUrl}` : ''}.`);
  if (!status) return;
  for (const line of publishAdvice(status, siteRelease, commit)) io.out(line);
  // A preview says nothing of redirects that only code which is not live names, so the command does.
  const unseen = outcome.redirects === undefined && redirectTables.length > 0;
  if (unseen && newCodeOf(status, siteRelease, commit) !== null) io.out(redirectsWaitLine(redirectTables));
}

const coreErrorOf = (error: unknown): { code: string; message: string } | undefined =>
  (error as { coreError?: { code: string; message: string } }).coreError;

/** A refusal here or an error of the server, printed and kept in the outcome. */
function reportFailure(error: unknown, outcome: PreviewOutcome, io: ConnectIO, verbose: boolean): void {
  const coreError = coreErrorOf(error);
  if (!(error instanceof ConnectRefused) && !coreError) throw error;
  const message = coreError ? `${coreError.code}: ${coreError.message}` : (error as Error).message;
  io.err(message);
  const stored = error instanceof StepFailed ? operationProblems(error.operation) : [];
  if (error instanceof StepFailed) for (const line of operationProblemLines(error.operation, { verbose })) io.err(line);
  const refusal = { code: coreError?.code ?? 'PREVIEW_REFUSED', message: coreError?.message ?? message };
  const errors = stored.length > 0 ? stored : [problemOf({ ...refusal, severity: 'error' })];
  outcome.problems.unshift(...errors);
}

/** Pushes the pages and code, previews them, prints the address. Exit 0 previewed, 1 refused or failed. */
export async function previewProject(
  { cwd, env, verbose = false }: { cwd: string; env: NodeJS.ProcessEnv; verbose?: boolean },
  io: ConnectIO,
): Promise<PreviewOutcome> {
  const empty = { siteRelease: null, previewUrl: null, notSent: [], unknownKinds: [], problems: [] };
  const outcome: PreviewOutcome = { exit: 1, ...empty };
  try {
    const connection = await readConnection(cwd);
    if (!connection)
      throw new ConnectRefused(
        `This folder is not linked to a site: run \`${C} site create <id>\` or \`${C} site link <id>\` first.`,
      );
    const { core, server } = await signedInTo({ server: connection.server, env }, io);
    const commit = await committedCode(cwd, env);
    const scan = await localContent(cwd, io, outcome);
    const source = (await core.sources.list({ site: connection.site })).sources.find(
      (candidate) => candidate.plugin === 'cli-push',
    );
    if (!source)
      throw new ConnectRefused(
        `Site ${connection.site} on ${server} takes no pages from a project folder (no cli-push source).`,
      );
    const before = await core.sites.status({ site: connection.site });
    if (!before.live) throw new ConnectRefused(noFirstRelease(connection.site, server));
    const { tokenFor } = await import('./remote/session.js');
    const target = { origin: server, site: connection.site, token: tokenFor(server, env) };
    const run = { core, site: connection.site, io, outcome };
    const selected = { id: source.id, snapshot: source.selected?.snapshot ?? null };
    const tables = await contentTables(cwd, source.id, commit.commit);
    const content = { scan, target, source: selected, tables: tables.all };
    const { built, status } = await buildProject(run, commit, content, before.preview?.site_release ?? null);
    const siteRelease = reportBuilt(run, built);
    await saveLastPreview(cwd, {
      server: connection.server,
      site: connection.site,
      siteRelease,
      commit: commit.commit,
      at: new Date().toISOString(),
    });
    await reportPreview(run, { status, siteRelease, commit: commit.commit, redirectTables: tables.redirects });
  } catch (error) {
    reportFailure(error, outcome, io, verbose);
  }
  return outcome;
}

/** A site made without code (`--no-code`, or a Git history too large to send) has no release 1 to preview on. */
const noFirstRelease = (site: string, server: string): string =>
  `Site ${site} on ${server} has no release 1 yet: it was created without code, and a preview needs it. ` +
  `\`${C} code prepare\` on the server makes it, where the server has the site's repository. Without one, create ` +
  `another site with \`${C} connect --create <id> --force\` from a commit that can be sent (at most 512 KiB of Git ` +
  'history). Nothing was sent.';

/** The push, again while the server is busy; an older engine's refusal of data files said as such. */
async function pushWhileBusy(
  push: () => Promise<Operation>,
  files: readonly PushFile[],
  server: string,
  io: ConnectIO,
): Promise<Operation> {
  const onWait = () => io.out('The previous push is still being read on the server; trying again…');
  try {
    return await whileBusy(push, { onWait });
  } catch (error) {
    throw olderEngineRefusal(error, files, server) ?? error;
  }
}

/**
 * Calls `fn` again while the server answers a retryable `busy` refusal (PUSH_BUSY, PREVIEW_BUSY), with a
 * growing pause, up to `limitMs`; then the last refusal stands ("try again").
 */
export async function whileBusy<T>(
  fn: () => Promise<T>,
  {
    limitMs = 120_000,
    firstDelayMs = 1_000,
    onWait = () => {},
    sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: { limitMs?: number; firstDelayMs?: number; onWait?: () => void; sleep?: (ms: number) => Promise<unknown> } = {},
): Promise<T> {
  const deadline = Date.now() + limitMs;
  for (let delay = firstDelayMs, told = false; ; delay = Math.min(delay * 2, 10_000)) {
    try {
      return await fn();
    } catch (error) {
      const coreError = (error as { coreError?: { category: string; retryable: boolean } }).coreError;
      if (!coreError || coreError.category !== 'busy' || !coreError.retryable || Date.now() + delay > deadline)
        throw error;
      if (!told) onWait();
      told = true;
      await sleep(delay);
    }
  }
}

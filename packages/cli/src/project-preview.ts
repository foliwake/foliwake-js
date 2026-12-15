// `foliwake preview` in a project folder linked to a site (`.foliwake/connection.json`,
// written by `site create` / `site link`): sends the folder's pages and its last commit's
// code to the server and rebuilds the site's preview there.
// Pages may be uncommitted (they are content); code must be committed.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { CoreCaller, Operation, SiteStatus } from './core-types.js';
import { COMMAND } from './settings.js';
import { ConnectRefused, type ConnectIO, projectCommit, signedInTo } from './connect.js';
import { newCodeOf } from './publish-code.js';
import { type PushFile, contentPush, olderEngineRefusal, skippedLines } from './project-files.js';
import { syncProblemLines } from './render/sync.js';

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

/** Remembers the preview `publish` takes when it is given none. */
export async function saveLastPreview(cwd: string, last: LastPreview): Promise<void> {
  await mkdir(path.dirname(lastPreviewFile(cwd)), { recursive: true });
  await writeFile(lastPreviewFile(cwd), `${JSON.stringify(last, null, 2)}\n`);
}

/**
 * How to publish the preview just built. With new site code (its code is not live), publishing also releases
 * that code; `publish` asks for both, so no `--expect` command is offered that the server would refuse.
 */
export function publishAdvice(status: SiteStatus, siteRelease: string, commit: string): string[] {
  const newCode = newCodeOf(status, siteRelease, commit);
  if (!newCode)
    return [`Publish it with \`${C} publish --expect ${siteRelease} <page-id>…\` on the server, or in the admin.`];
  return [
    `This preview uses new site code (${newCode.code}, commit ${commit.slice(0, 7)}). Publishing it also ` +
      'releases that code, which changes every page of the site.',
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

/** Pushes the pages and code, previews them, prints the address. Exit 0 previewed, 1 refused or failed. */
export async function previewProject(
  { cwd, env, verbose = false }: { cwd: string; env: NodeJS.ProcessEnv; verbose?: boolean },
  io: ConnectIO,
): Promise<{ exit: number; siteRelease: string | null; previewUrl: string | null }> {
  try {
    const connection = await readConnection(cwd);
    if (!connection)
      throw new ConnectRefused(
        `This folder is not linked to a site: run \`${C} site create <id>\` or \`${C} site link <id>\` first.`,
      );
    const { core, server } = await signedInTo({ server: connection.server, env }, io);
    const commit = await projectCommit(cwd, env, { codeOnly: true });
    if ('none' in commit) throw new ConnectRefused(`The code is not sent: ${commit.none}.`);
    if (commit.dirty)
      throw new ConnectRefused(
        'The code has uncommitted changes (components/, scripts/, styles/ or other files outside content/): commit ' +
          'them, then preview again. Pages in content/ may stay uncommitted.',
      );
    const source = (await core.sources.list({ site: connection.site })).sources.find(
      (candidate) => candidate.plugin === 'cli-push',
    );
    if (!source)
      throw new ConnectRefused(
        `Site ${connection.site} on ${server} takes no pages from a project folder (no cli-push source).`,
      );
    const { tokenFor } = await import('./remote/session.js');
    const target = { origin: server, site: connection.site, token: tokenFor(server, env) };
    const { files, skipped } = await contentPush(cwd, target, io);
    if (skipped.length > 0) {
      const served = servedKinds(await core.sites.status({ site: connection.site }));
      for (const line of skippedLines(skipped, served)) io.err(line);
    }
    io.out(`Sending ${files.length} file(s) of ${CONTENT}/ to ${connection.site} on ${server}…`);
    const push = () =>
      core.sources.push({
        site: connection.site,
        source: source.id,
        files,
        expect: { selected: source.selected?.snapshot ?? null },
      });
    const pushed = await pushWhileBusy(push, files, server, io);
    const synced = await waitFor(core, pushed);
    if (synced.state !== 'succeeded') throw failure('Reading the pages', synced);

    const status = await core.sites.status({ site: connection.site });
    io.out(`Building the preview with code ${commit.commit.slice(0, 7)}…`);
    const previewed = await waitFor(
      core,
      await core.channels.preview({
        site: connection.site,
        pages: null,
        expect: { preview: status.preview?.site_release ?? null },
        code: { bundle: commit.bundle, commit: commit.commit },
      }),
    );
    const result = previewed.result as
      { siteRelease?: string | null; diagnostics?: Array<{ file: string; line: number; message: string }> } | undefined;
    for (const diagnostic of result?.diagnostics ?? [])
      io.err(`  ${diagnostic.file}:${diagnostic.line}: ${diagnostic.message}`);
    if (previewed.state !== 'succeeded' || !result?.siteRelease) throw failure('The preview', previewed);
    const previewUrl =
      (await core.sites.list()).sites.find((candidate) => candidate.id === connection.site)?.previewUrl ?? null;
    await saveLastPreview(cwd, {
      server: connection.server,
      site: connection.site,
      siteRelease: result.siteRelease,
      commit: commit.commit,
      at: new Date().toISOString(),
    });
    io.out(`Preview ${result.siteRelease} is ready${previewUrl && previewUrl !== '-' ? `: ${previewUrl}` : ''}.`);
    const built = await core.sites.status({ site: connection.site });
    for (const line of publishAdvice(built, result.siteRelease, commit.commit)) io.out(line);
    return { exit: 0, siteRelease: result.siteRelease, previewUrl: previewUrl === '-' ? null : previewUrl };
  } catch (error) {
    if (error instanceof ConnectRefused) {
      io.err(error.message);
      if (error instanceof StepFailed) for (const line of syncProblemLines(error.operation, { verbose })) io.err(line);
      return { exit: 1, siteRelease: null, previewUrl: null };
    }
    const coreError = (error as { coreError?: { code: string; message: string } }).coreError;
    if (!coreError) throw error;
    io.err(`${coreError.code}: ${coreError.message}`);
    return { exit: 1, siteRelease: null, previewUrl: null };
  }
}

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

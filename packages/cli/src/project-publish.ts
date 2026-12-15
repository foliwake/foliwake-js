// `foliwake publish` and `foliwake project unpublish` in a folder linked to a site.
// Publish: with no paths, the pages the last
// `foliwake preview` of this folder changed, with `expect` filled from it; paths of
// files or folders under content/ choose pages by their front matter id. The API
// always requires expect; this only fills it in. A terminal asks before anything
// goes live; scripts pass --yes. A preview built with new site code (the last commit's
// code, not live yet) goes live with that code: one question for both, or --yes --with-code
// (publish-code.ts).
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

import type { ChannelChanges, CoreCaller, Operation, OperationResult } from './core-types.js';
import { contentProblems, problemLines } from './render/problems.js';
import { COMMAND } from './settings.js';
import { frontMatterId } from './lib/front-matter.js';
import { ConnectRefused, type ConnectIO, signedInTo } from './connect.js';
import {
  type Connection,
  type LastPreview,
  lastPreviewFile,
  readConnection,
  saveLastPreview,
} from './project-preview.js';
import {
  type NewCode,
  byHandLines,
  codeChoice,
  codeLine,
  codeQuestion,
  newCodeOf,
  pageCount,
  publishPair,
  refusalAdvice,
} from './publish-code.js';

const C = COMMAND;
const WAIT_MS = 10 * 60 * 1000;

export interface PublishRequest {
  cwd: string;
  env: NodeJS.ProcessEnv;
  paths: string[];
  expect?: string | undefined;
  yes: boolean;
  /** With `yes`: also release the new site code the preview was built with (never without it). */
  withCode?: boolean;
  /** Asks the question in a terminal; null: no terminal. */
  confirm: ((question: string) => Promise<boolean>) | null;
}

/**
 * Page ids of the .md files under the given paths, read as the server's reader reads them (the
 * front-matter `id`, lib/front-matter.ts). The same rules as `preview`'s push: real
 * files and folders inside content/ only, no symbolic link anywhere (so no cycle either), no hidden name.
 */
async function pagesOf(cwd: string, paths: readonly string[]): Promise<Array<{ file: string; id: string }>> {
  const content = await realpath(path.join(cwd, 'content')).catch(() => {
    throw new ConnectRefused('This folder has no content/ folder of pages.');
  });
  const found: Array<{ file: string; id: string }> = [];
  async function visit(target: string): Promise<void> {
    const info = await lstat(target).catch(() => null);
    if (!info) throw new ConnectRefused(`${path.relative(cwd, target)} does not exist.`);
    if (info.isSymbolicLink())
      throw new ConnectRefused(
        `${path.relative(cwd, target)} is a symbolic link; pages are real files under content/.`,
      );
    if (info.isDirectory()) {
      for (const entry of (await readdir(target)).sort())
        if (!entry.startsWith('.')) await visit(path.join(target, entry));
      return;
    }
    if (!info.isFile() || !target.endsWith('.md')) return;
    const id = frontMatterId(await readFile(target));
    if (!id) throw new ConnectRefused(`${path.relative(cwd, target)} has no id in its front matter.`);
    found.push({ file: path.relative(cwd, target), id });
  }
  for (const given of paths) {
    const lexical = path.resolve(cwd, given);
    // Every folder on the way is checked by its real path: a linked folder above the file leaves content/.
    const real = await realpath(path.dirname(lexical)).then(
      (dir) => path.join(dir, path.basename(lexical)),
      () => lexical,
    );
    if (real !== content && !real.startsWith(`${content}${path.sep}`))
      throw new ConnectRefused(`${given} is not inside content/.`);
    await visit(real);
  }
  return found;
}

async function waitFor(core: CoreCaller, operation: Operation): Promise<Operation> {
  const { waitInSlices } = await import('./remote/wait-slices.js');
  return waitInSlices(
    (sliceMs) => core.operations.wait({ site: operation.site, id: operation.id, until: 'commit', timeoutMs: sliceMs }),
    { until: 'commit', timeoutMs: WAIT_MS },
  );
}

async function confirmed(request: PublishRequest, question: string): Promise<boolean> {
  if (request.yes) return true;
  if (!request.confirm)
    throw new ConnectRefused(
      `Not a terminal: pass --yes to ${question.toLowerCase().replace(/\?$/, '')} without being asked.`,
    );
  return request.confirm(question);
}

/** What `finish` says of the operation: when it succeeded, and when it did not. */
interface Verbs {
  done: string;
  failed: string;
}

async function finish(operation: Operation, io: ConnectIO, verbs: Verbs): Promise<number> {
  const result = operation.result as
    | { siteRelease?: string | null; generation?: number | null; code?: string | null; message?: string | null }
    | undefined;
  if (operation.state !== 'succeeded') {
    io.err(
      `${verbs.failed} ` +
        `(${operation.state}${operation.error ? `: ${operation.error.code}: ${operation.error.message}` : ''}).`,
    );
    const { diagnostics = [] } = (operation.result ?? {}) as Partial<OperationResult>;
    for (const line of problemLines(contentProblems(diagnostics), { indent: '  ' })) io.err(line);
    const advice = refusalAdvice(operation.error);
    if (advice) io.err(advice);
    return 1;
  }
  io.out(`${verbs.done}: live is release ${result?.generation ?? '?'} (${result?.siteRelease ?? '?'}).`);
  if (operation.delivery?.state === 'pending')
    io.out(`The cache refresh is still running; \`${C} operation recover\` on the server finishes it.`);
  return 0;
}

export interface PublishOutcome {
  exit: number;
  pages: string[];
  operation: Operation | null;
  /** The code release that went live with the pages (`--with-code` or a yes to the question), if any. */
  code: string | null;
}

const nothingDone = (exit: number): PublishOutcome => ({ exit, pages: [], operation: null, code: null });

async function linkedConnection(cwd: string): Promise<Connection> {
  const connection = await readConnection(cwd);
  if (!connection)
    throw new ConnectRefused(
      `This folder is not linked to a site: run \`${C} site create <id>\` or \`${C} site link <id>\` first.`,
    );
  return connection;
}

/** The last `foliwake preview` of this folder, when it was of the linked site. */
async function lastPreviewOf(cwd: string, connection: Connection): Promise<LastPreview | null> {
  const last = await readFile(lastPreviewFile(cwd), 'utf8').then(
    (text) => JSON.parse(text) as LastPreview,
    () => null,
  );
  return last && last.site === connection.site && last.server === connection.server ? last : null;
}

function reviewedPreview(request: PublishRequest, last: LastPreview | null): string {
  if (request.expect) return request.expect;
  if (last) return last.siteRelease;
  throw new ConnectRefused(
    `There is no preview of this folder to publish: run \`${C} preview\` first (or name one with --expect sr_…).`,
  );
}

type ChangedPages = Map<string, ChannelChanges['pages'][number]>;

async function changedPagesOf(core: CoreCaller, site: string, preview: string): Promise<ChangedPages> {
  const changes = await core.channels.changes({ site, preview }).catch((error: unknown) => {
    if ((error as { coreError?: { code: string } }).coreError?.code === 'PREVIEW_CHANGED')
      throw new ConnectRefused(
        `The preview changed since your last \`${C} preview\`; run it again, review it, then publish.`,
      );
    throw error;
  });
  return new Map(changes.pages.map((page) => [page.id, page]));
}

/** With no paths, every changed page; with paths, their pages that the preview changes. */
async function chosenPages(request: PublishRequest, changed: ChangedPages, io: ConnectIO): Promise<string[]> {
  if (request.paths.length === 0) return [...changed.keys()];
  const pages: string[] = [];
  for (const { file, id } of await pagesOf(request.cwd, request.paths)) {
    if (changed.has(id)) pages.push(id);
    else io.err(`${file}: nothing to publish (not in this preview, or live has it as it is).`);
  }
  return [...new Set(pages)];
}

function listPages(io: ConnectIO, preview: string, pages: readonly string[], changed: ChangedPages): void {
  io.out(`From preview ${preview}:`);
  for (const id of pages)
    io.out(`  ${changed.get(id)?.change === 'new' ? 'new    ' : 'changed'}  ${id}  (${changed.get(id)?.path ?? ''})`);
}

/** Everything `publish` read before it decides: the site, the reviewed preview and the pages chosen from it. */
interface Publication {
  core: CoreCaller;
  site: string;
  preview: string;
  pages: string[];
  changed: ChangedPages;
  last: LastPreview | null;
}

/** The reviewed preview has new site code: one question for code and pages, then the three steps. */
async function publishWithCode(
  request: PublishRequest,
  publication: Publication,
  newCode: NewCode,
  io: ConnectIO,
): Promise<PublishOutcome> {
  const { core, site, preview, pages, changed, last } = publication;
  listPages(io, preview, pages, changed);
  io.out(codeLine(newCode));
  const terminal = request.confirm !== null;
  const choice = codeChoice(newCode, { yes: request.yes, withCode: request.withCode === true, terminal });
  if (typeof choice === 'object') throw new ConnectRefused(choice.refused);
  if (choice === 'ask' && !(await request.confirm?.(codeQuestion(pages.length)))) {
    io.out('Nothing was published.');
    for (const line of byHandLines(newCode)) io.out(line);
    return nothingDone(0);
  }
  const onRebuilt = async (siteRelease: string): Promise<void> => {
    if (last?.siteRelease === preview) await saveLastPreview(request.cwd, { ...last, siteRelease });
  };
  const pair = { site, reviewed: preview, newCode, pages, paths: request.paths, onRebuilt };
  const outcome = await publishPair(core, pair, io);
  return {
    exit: outcome.exit,
    pages: outcome.operation ? pages : [],
    operation: outcome.operation,
    code: outcome.released ? newCode.code : null,
  };
}

/** The pages of the reviewed preview on the live code. */
async function publishPages(request: PublishRequest, publication: Publication, io: ConnectIO): Promise<PublishOutcome> {
  const { core, site, preview, pages, changed } = publication;
  if (pages.length === 0) {
    io.out('Nothing to publish: the preview changes no page on live.');
    return nothingDone(0);
  }
  listPages(io, preview, pages, changed);
  if (!(await confirmed(request, `Publish these ${pageCount(pages.length)} to live?`))) {
    io.out('Nothing was published.');
    return nothingDone(0);
  }
  const operation = await waitFor(core, await core.channels.publish({ site, pages, expect: { preview } }));
  const verbs = {
    done: `Published ${pageCount(pages.length)}`,
    failed: `Publishing ${pageCount(pages.length)} failed`,
  };
  return { exit: await finish(operation, io, verbs), pages, operation, code: null };
}

export async function publishProject(request: PublishRequest, io: ConnectIO): Promise<PublishOutcome> {
  try {
    const connection = await linkedConnection(request.cwd);
    const last = await lastPreviewOf(request.cwd, connection);
    const preview = reviewedPreview(request, last);
    const { core } = await signedInTo({ server: connection.server, env: request.env }, io);
    const changed = await changedPagesOf(core, connection.site, preview);
    const pages = await chosenPages(request, changed, io);
    const publication = { core, site: connection.site, preview, pages, changed, last };
    const commit = last?.siteRelease === preview ? last.commit : null;
    const newCode = newCodeOf(await core.sites.status({ site: connection.site }), preview, commit);
    if (newCode) return await publishWithCode(request, publication, newCode, io);
    return await publishPages(request, publication, io);
  } catch (error) {
    return nothingDone(failure(error, io));
  }
}

export async function unpublishProject(request: PublishRequest, io: ConnectIO): Promise<PublishOutcome> {
  try {
    const connection = await linkedConnection(request.cwd);
    if (request.paths.length === 0)
      throw new ConnectRefused('Name the pages to take off live: files or folders under content/.');
    const pages = [...new Set((await pagesOf(request.cwd, request.paths)).map((page) => page.id))];
    const { core } = await signedInTo({ server: connection.server, env: request.env }, io);
    const live = request.expect ?? (await core.sites.status({ site: connection.site })).live?.site_release;
    if (!live) throw new ConnectRefused('This site has nothing live.');
    io.out(`From live ${live}: ${pages.join(', ')}`);
    if (!(await confirmed(request, `Take these ${pageCount(pages.length)} off live?`))) {
      io.out('Nothing was changed.');
      return nothingDone(0);
    }
    const operation = await waitFor(
      core,
      await core.channels.unpublish({ site: connection.site, pages, expect: { live } }),
    );
    const verbs = {
      done: `Took ${pageCount(pages.length)} off live`,
      failed: `Taking ${pageCount(pages.length)} off live failed`,
    };
    return { exit: await finish(operation, io, verbs), pages, operation, code: null };
  } catch (error) {
    return nothingDone(failure(error, io));
  }
}

function failure(error: unknown, io: ConnectIO): number {
  if (error instanceof ConnectRefused) {
    io.err(error.message);
    return 1;
  }
  const coreError = (error as { coreError?: { code: string; message: string } }).coreError;
  if (!coreError) throw error;
  io.err(`${coreError.code}: ${coreError.message}`);
  return 1;
}

/** A yes/no question in a terminal (null when stdin or stdout is not one). */
export function terminalConfirm(
  stdin: Readable & { isTTY?: boolean },
  stdout: Writable & { isTTY?: boolean },
): PublishRequest['confirm'] {
  if (!stdin.isTTY || !stdout.isTTY) return null;
  return async (message) => {
    const { confirm, isCancel } = await import('@clack/prompts');
    const answer = await confirm({ input: stdin, output: stdout, message, initialValue: false });
    return !isCancel(answer) && answer === true;
  };
}

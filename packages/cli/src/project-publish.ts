// `foliwake publish` and `foliwake project unpublish` in a folder linked to a site.
// Publish: with no paths, the pages the last
// `foliwake preview` of this folder changed, with `expect` filled from it; paths of
// files or folders under content/ choose pages by their front matter id. The API
// always requires expect; this only fills it in. A terminal asks before anything
// goes live; scripts pass --yes. A preview built with new site code (the last commit's
// code, not live yet) goes live with that code in one release: one question for both, or
// --yes --with-code (publish-code.ts, publish-one-release.ts).
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import type { ChannelChanges, CoreCaller, Operation } from './core-types.js';
import { operationProblemLines } from './render/operation-problems.js';
import { type Selection, previewAgain, publishCommand } from './publish-command.js';
import { COMMAND } from './settings.js';
import { frontMatterId } from './lib/front-matter.js';
import { ConnectRefused, type ConnectIO, signedInTo } from './connect.js';
import { type Connection, type LastPreview, lastPreviewFile, readConnection } from './project-preview.js';
import {
  type CodeChoice,
  type NewCode,
  byHandLines,
  codeChoice,
  codeLine,
  codeQuestion,
  codeRoleRefusal,
  newCodeOf,
  TEXTS_NOT_COMPARED,
  notToldLine,
  pageCount,
  refusalAdvice,
  waitingLine,
} from './publish-code.js';
import { followPublication } from './follow-publication.js';
import { publishOneRelease } from './publish-one-release.js';
import { redirectsText } from './redirect-changes.js';
import { type LeftOutLanguages, leftOutLines } from './render/left-out-languages.js';
import { type SitemapReport, sitemapLine } from './render/sitemap.js';
import { requireKnownPages } from './release-diff/one-page.js';
import { releaseChanged } from './release-diff/read-diff.js';
import { notTold, previewContent } from './reviewed-content.js';
import {
  type Review,
  alreadyLive,
  approval,
  incomplete,
  resultOf,
  needsOmissions,
  reviewLines,
  reviewOf,
  reviewQuestion,
} from './redirects/review.js';
import { OutcomeUnknown } from './step-answer.js';
import { CoreFailure, type CoreError } from './remote/core-failure.js';

const C = COMMAND;

export interface PublishRequest {
  cwd: string;
  env: NodeJS.ProcessEnv;
  paths: string[];
  /** `--page`: more pages, by ID or by address in the preview. */
  pages?: string[];
  expect?: string | undefined;
  yes: boolean;
  redirects?: boolean;
  acceptOmissions?: boolean;
  all?: boolean;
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
export async function pagesOf(cwd: string, paths: readonly string[]): Promise<Array<{ file: string; id: string }>> {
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

/** Nobody agreed, and nobody can be asked: exit 2, as in every command (terminal.ts). */
class NotAgreed extends ConnectRefused {}

async function confirmed(request: PublishRequest, question: string): Promise<boolean> {
  if (request.yes) return true;
  if (!request.confirm)
    throw new NotAgreed(
      `Not a terminal: pass --yes to ${question.toLowerCase().replace(/\?$/, '')} without being asked.`,
    );
  return request.confirm(question);
}

/** What `finish` says of the operation: when it succeeded, and when it did not. */
interface Verbs {
  done: string;
  failed: string;
  /** What was named on the command line and the preview it was chosen from, for the command that a refusal names. */
  chosen?: Selection;
  expect?: string;
}

const chosenIn = ({ paths, pages = [] }: PublishRequest): Selection => ({ paths, pages });

async function finish(operation: Operation, io: ConnectIO, verbs: Verbs): Promise<number> {
  const result = resultOf(operation);
  if (operation.state !== 'succeeded') {
    io.err(
      `${verbs.failed} ` +
        `(${operation.state}${operation.error ? `: ${operation.error.code}: ${operation.error.message}` : ''}).`,
    );
    for (const line of operationProblemLines(operation)) io.err(line);
    const advice = refusalAdvice(operation.error, verbs.chosen, verbs.expect);
    if (advice) io.err(advice);
    return 1;
  }
  if (result?.state === 'noop') {
    io.out(result.accepted?.redirects ? alreadyLive + '.' : 'Nothing to change.');
    return 0;
  }
  io.out(`${verbs.done}: live is release ${result?.generation ?? '?'} (${result?.siteRelease ?? '?'}).`);
  const sitemap = sitemapLine(result);
  if (sitemap) io.out(sitemap);
  for (const line of leftOutLines(result)) io.out(line);
  if (operation.delivery?.state === 'pending')
    io.out(`The cache refresh is still running; \`${C} operation recover\` on the server finishes it.`);
  return 0;
}

/** What `publish` and `project unpublish` answer; `--json` prints it without `exit` (README, "publish --json"). */
export interface PublishOutcome {
  review?: Review;
  error?: CoreError;
  exit: number;
  /** `unknown`: the server did not say whether live changed. */
  outcome: 'published' | 'partial' | 'unpublished' | 'nothing' | 'refused' | 'unknown';
  /** The pages that went live (or off live); empty when none did. */
  pages: string[];
  /** The operation that changed the pages; null when they went live with new code (a release of its own kind). */
  operation: Operation | null;
  /** The code release that went live with the pages (`--with-code` or a yes to the question), if any. */
  code: string | null;
  /** The live release this made (sr_…); null when live did not change. */
  siteRelease: string | null;
  /** Everything said on stderr: why it was refused, what to do, warnings of a publication that succeeded. */
  messages: string[];
  /**
   * With new code (`operation` is null then): the pages that the server reports as left out of the links between
   * languages. A publication on the live code has them in `operation.result`.
   */
  leftOutLanguages?: LeftOutLanguages;
  /** With new code: what the server says of the sitemap of the release. On the live code: in `operation.result`. */
  sitemap?: SitemapReport;
}

const nothingDone = (exit: number): PublishOutcome => ({
  exit,
  outcome: exit === 0 ? 'nothing' : 'refused',
  pages: [],
  operation: null,
  code: null,
  siteRelease: null,
  messages: [],
});

/** How a finished operation on pages ended. */
function operationOutcome(
  operation: Operation,
  { done, pages, exit }: { done: 'published' | 'unpublished'; pages: string[]; exit: number },
): PublishOutcome {
  if (operation.state === 'succeeded' && resultOf(operation)?.state !== 'noop')
    return { ...nothingDone(exit), outcome: done, pages, operation, siteRelease: releaseOf(operation) };
  return { ...nothingDone(exit), operation };
}

/** Runs a command with its stderr lines kept for the answer; what it throws becomes its outcome. */
async function answered(
  command: 'publish' | 'unpublish',
  io: ConnectIO,
  run: (io: ConnectIO) => Promise<PublishOutcome>,
): Promise<PublishOutcome> {
  const messages: string[] = [];
  const err = (text = '') => {
    messages.push(text);
    io.err(text);
  };
  const recording = { ...io, err };
  try {
    return { ...(await run(recording)), messages };
  } catch (error) {
    const outcome = { ...nothingDone(failure(error, recording)), messages };
    if (command === 'publish' && error instanceof CoreFailure) return { ...outcome, error: error.coreError };
    return error instanceof OutcomeUnknown ? { ...outcome, outcome: 'unknown', operation: error.operation } : outcome;
  }
}

const releaseOf = (operation: Operation): string | null => resultOf(operation)?.siteRelease ?? null;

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

async function changedPagesOf(
  core: CoreCaller,
  site: string,
  preview: string,
  chosen: Selection,
  redirects: boolean,
): Promise<{ changed: ChangedPages; live: string | null }> {
  const changes = await core.channels.changes({ site, preview }).catch((error: unknown) => {
    if ((error as { coreError?: { code: string } }).coreError?.code === 'PREVIEW_CHANGED') {
      const next = redirects
        ? `Run \`${C} preview --redirects\` and review the pages and redirects again.`
        : previewAgain(chosen);
      const message = `The preview changed since it was reviewed. ${next}`;
      if (error instanceof CoreFailure) throw new CoreFailure({ ...error.coreError, message }, error);
      throw new ConnectRefused(message);
    }
    throw error;
  });
  const changed = new Map(changes.pages.map((page) => [page.id, page]));
  if (redirects) {
    const unresolved = chosen.pages.filter((name) => changedPage(changed, name) === undefined);
    await requireKnownPages(core, site, changes, unresolved);
  }
  return { changed, live: changes.live };
}

/** The changed page of `--page`: an address begins with `/`, an ID never does. */
function changedPage(changed: ChangedPages, asked: string): string | undefined {
  if (!asked.startsWith('/')) return changed.get(asked)?.id;
  return [...changed.values()].find(({ path: address }) => address === asked)?.id;
}

/** Whether pages were named: then nothing else goes live, also when none of them is there to publish. */
const isNarrowed = ({ paths, pages = [] }: PublishRequest): boolean => paths.length + pages.length > 0;

/** With nothing named, every changed page; else those of the paths and of `--page` that the preview changes. */
async function chosenPages(request: PublishRequest, changed: ChangedPages, io: ConnectIO): Promise<string[]> {
  const named = request.pages ?? [];
  if (!isNarrowed(request)) return [...changed.keys()];
  const pages: string[] = [];
  for (const asked of named) {
    const id = changedPage(changed, asked);
    if (id !== undefined) pages.push(id);
    else io.err(`${asked}: nothing to publish (not in this preview, or live has it as it is).`);
  }
  const files = request.paths.length === 0 ? [] : await pagesOf(request.cwd, request.paths); // only they need content/
  for (const { file, id } of files) {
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
}

const newPagesOf = (changed: ChangedPages): string[] =>
  [...changed.values()].filter((page) => page.change === 'new').map((page) => page.id);

/** The decision about new code; throws when the flags or the caller's role refuse it. */
async function decideCode(
  request: PublishRequest,
  { core, site, preview }: Publication,
  newCode: NewCode,
): Promise<Exclude<CodeChoice, object>> {
  const terminal = request.confirm !== null;
  const choice = codeChoice(newCode, { yes: request.yes, withCode: request.withCode === true, terminal });
  if (typeof choice === 'object') throw new NotAgreed(choice.refused);
  const command = publishCommand(chosenIn(request), { expect: preview, withCode: true });
  const roleRefusal = choice === 'pages' ? null : await codeRoleRefusal(core, site, command);
  if (roleRefusal) throw new ConnectRefused(roleRefusal);
  return choice;
}

/** The reviewed preview has new site code: one question for code and pages, then one release of both. */
async function publishWithCode(
  request: PublishRequest,
  publication: Publication,
  newCode: NewCode,
  io: ConnectIO,
): Promise<PublishOutcome> {
  const { core, site, preview, pages, changed } = publication;
  const choice = await decideCode(request, publication, newCode);
  if (choice === 'pages') {
    io.out(waitingLine(newCode, chosenIn(request), preview));
    return publishPages(request, publication, io);
  }
  listPages(io, preview, pages, changed);
  io.out(codeLine(newCode));
  const content = await previewContent(core, { site, preview }, pages);
  const { redirects } = content;
  if (redirects !== null) io.out(`  redirects of the whole site: ${redirectsText(redirects)}`);
  const untold = notTold(content);
  if (untold.length > 0) io.err(notToldLine(untold));
  io.err(TEXTS_NOT_COMPARED);
  const newPages = newPagesOf(changed);
  if (choice === 'ask' && !(await request.confirm?.(codeQuestion(pages.length, redirects)))) {
    io.out('Nothing was published.');
    const chosen = newPages.filter((page) => pages.includes(page));
    for (const line of byHandLines(newCode, chosen)) io.out(line);
    return nothingDone(0);
  }
  const chosen = chosenIn(request);
  const confirm = choice === 'ask' ? request.confirm : null;
  const release = { site, reviewed: preview, content, newCode, pages, newPages, chosen, confirm };
  const live = await publishOneRelease(core, release, io);
  if (live === null) return nothingDone(0);
  const leftOut = live.leftOutLanguages ? { leftOutLanguages: live.leftOutLanguages } : {};
  const sitemap = live.sitemap ? { sitemap: live.sitemap } : {};
  return {
    ...nothingDone(0),
    outcome: 'published',
    pages,
    code: newCode.code,
    siteRelease: live.siteRelease,
    ...leftOut,
    ...sitemap,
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
  const operation = await followPublication(core, () => core.channels.publish({ site, pages, expect: { preview } }));
  const verbs = {
    done: `Published ${pageCount(pages.length)}`,
    failed: `Publishing ${pageCount(pages.length)} failed`,
    chosen: chosenIn(request),
    expect: preview,
  };
  return operationOutcome(operation, { done: 'published', pages, exit: await finish(operation, io, verbs) });
}

/** A review of the table alone that adds, replaces, removes and leaves out no row. */
const changesNothing = (review: Review, pages: readonly string[]): boolean =>
  pages.length === 0 && review.total === 0 && review.omitted === 0;

async function publishRedirects(
  request: PublishRequest,
  publication: Publication,
  live: string | undefined,
  io: ConnectIO,
): Promise<PublishOutcome> {
  const { core, site, preview, pages, changed } = publication;
  if (!live) throw new ConnectRefused('There is no live release to compare.');
  const review = await reviewOf(core, { site, pages, expect: { live, preview } });
  if (pages.length) listPages(io, preview, pages, changed);
  for (const line of reviewLines(review, !!request.all)) io.out(line);
  if (changesNothing(review, pages)) {
    // Nothing to agree to: as `publish` without the flag, this is no refusal, with or without a terminal.
    io.out(`${alreadyLive}.`);
    return { ...nothingDone(0), review };
  }
  if ((!request.yes && !request.confirm) || (review.omitted && request.yes && !request.acceptOmissions)) {
    io.err(review.omitted ? needsOmissions : 'Nobody can be asked here. Add --yes. Nothing was published.');
    return { ...nothingDone(2), review };
  }
  const action = pages.length ? `Publish ${pageCount(pages.length)} and these redirects` : 'Publish these redirects';
  if (!(await confirmed(request, reviewQuestion(action, review, !!pages.length)))) {
    io.out('Nothing was published.');
    return { ...nothingDone(0), review };
  }
  const operation = await followPublication(core, () => core.channels.publish({ site, pages, ...approval(review) }));
  const problem = operation.state === 'succeeded' && incomplete(operation, !!pages.length);
  if (problem) {
    io.err(problem);
    const accepted = resultOf(operation)?.accepted;
    const outcome = !accepted ? 'unknown' : accepted.pages || accepted.redirects ? 'partial' : 'refused';
    return {
      ...nothingDone(1),
      review,
      operation,
      outcome,
      pages: accepted?.pages ? pages : [],
      siteRelease: releaseOf(operation),
    };
  }
  const done = pages.length ? 'Published the pages and redirects' : 'Published the redirects';
  const exit = await finish(operation, io, { done, failed: 'Publication failed' });
  return { ...operationOutcome(operation, { done: 'published', pages, exit }), review };
}

export function publishProject(request: PublishRequest, stdio: ConnectIO): Promise<PublishOutcome> {
  return answered('publish', stdio, async (io) => {
    const connection = await linkedConnection(request.cwd);
    const last = await lastPreviewOf(request.cwd, connection);
    const preview = reviewedPreview(request, last);
    const { core } = await signedInTo({ server: connection.server, env: request.env }, io);
    const tableOnly = request.redirects && !isNarrowed(request);
    const comparison = tableOnly
      ? null
      : await changedPagesOf(core, connection.site, preview, chosenIn(request), !!request.redirects);
    const changed: ChangedPages = comparison?.changed ?? new Map();
    const pages = await chosenPages(request, changed, io);
    if (!request.redirects && pages.length === 0 && isNarrowed(request)) {
      io.out('Nothing was published: the preview changes none of the pages you named.');
      return nothingDone(0);
    }
    const publication = { core, site: connection.site, preview, pages, changed };
    const commit = last?.siteRelease === preview ? last.commit : null;
    const status = await core.sites.status({ site: connection.site });
    const newCode = newCodeOf(status, preview, commit);
    if (request.redirects) {
      if (comparison && comparison.live !== (status.live?.site_release ?? null)) throw releaseChanged();
      if (request.withCode || (newCode && !newCode.waiting)) {
        throw new ConnectRefused(
          'This review needs the live code. Release new code separately and preview redirects again.',
        );
      }
      return publishRedirects(request, publication, status.live?.site_release, io);
    }
    if (newCode) return await publishWithCode(request, publication, newCode, io);
    return await publishPages(request, publication, io);
  });
}

export function unpublishProject(request: PublishRequest, stdio: ConnectIO): Promise<PublishOutcome> {
  return answered('unpublish', stdio, async (io) => {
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
    const operation = await followPublication(core, () =>
      core.channels.unpublish({ site: connection.site, pages, expect: { live } }),
    );
    const verbs = {
      done: `Took ${pageCount(pages.length)} off live`,
      failed: `Taking ${pageCount(pages.length)} off live failed`,
    };
    return operationOutcome(operation, { done: 'unpublished', pages, exit: await finish(operation, io, verbs) });
  });
}

function failure(error: unknown, io: ConnectIO): number {
  if (error instanceof ConnectRefused) {
    io.err(error.message);
    return error instanceof NotAgreed ? 2 : 1;
  }
  const coreError = (error as { coreError?: { code: string; message: string } }).coreError;
  if (!coreError) throw error;
  io.err(`${coreError.code}: ${coreError.message}`);
  return 1;
}

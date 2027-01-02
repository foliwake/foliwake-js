// Reading a page from the origin (the envelope: the only thing an app caches) and preparing it per request
// (design §6.5, §9.4): check → rewrite media and links → the app's transform → check again.
import { createHash } from 'node:crypto';
import type { ChannelName, CodeReleaseId, FoliwakePageData, PageEnvelope } from '@foliwake/blocks-contract/page';
import { appOf, type FoliwakeAppConfig } from './config.js';
import { GRANT_RESULT_HEADER } from './constants.js';
import { FoliwakePageError } from './errors.js';
import { checkBody, componentNames, elements, serialize, type HtmlNode } from './html.js';
import { firstHeading } from './page-title.js';
import { mediaRewriter } from './media-rewrite.js';
import type { OriginClient } from './origin.js';
import { checkPagePath, discardBody, envelopeOf, refuseStatus, requestPlainPage } from './plain-page.js';

export { FoliwakePageError, type PageErrorDetails, type PageErrorKind } from './errors.js';
export { plainPath } from './plain-page.js';
export { pageImportMap } from '@foliwake/blocks-contract/import-map';
export type { PageEnvelope, FoliwakePageData } from '@foliwake/blocks-contract/page';

const MODE = /^[a-z][a-z0-9-]{0,31}$/;

/** This read sends no grant. An answer to one is a member's page that a cache or a proxy gave to the wrong reader. */
async function refuseGrantAnswer(response: Response, path: string): Promise<void> {
  if (!response.headers.has(GRANT_RESULT_HEADER)) return;
  await discardBody(response);
  const message = `The answer for ${path} belongs to a signed grant, which this read does not send: a cache mixes readers.`;
  throw new FoliwakePageError('invalid', message, { status: response.status });
}

/**
 * Reads `<path>.plain.html` from the channel's origin. Primitive inputs only, no callbacks and no signal
 * (an internal 10 s timeout), so it can run inside a cache function. Refuses paths outside `app.pages`.
 *
 * @param site - The config's site (`config.site`); another site is refused.
 * @param path - The page path (`/`, `/lessons/a`).
 * @returns The envelope; throws FoliwakePageError (`not_found`, `not_allowed`, `origin`, `unauthorized`, …).
 */
export async function readEnvelope(config: FoliwakeAppConfig, client: OriginClient, site: string, channel: ChannelName, path: string): Promise<PageEnvelope> {
  if (site !== config.site) throw new FoliwakePageError('not_allowed', `This app reads the site ${config.site}, not ${site}.`);
  if (channel !== 'live' && channel !== 'preview') throw new FoliwakePageError('not_allowed', 'channel must be live or preview');
  checkPagePath(config, path);
  const response = await requestPlainPage(client, channel, path);
  await refuseStatus(response, channel, path);
  await refuseGrantAnswer(response, path);
  return envelopeOf(response, { client, site, channel, path });
}

/** Options of `preparePage`. */
export interface PrepareOptions {
  /**
   * The site's mode of the page (a token, `[a-z][a-z0-9-]`, at most 32 characters), given to the blocks as
   * `host.mode`; absent → none. `exam` is refused: the assessment extension's exam needs answers stripped by the
   * origin, which does not exist yet, so an exam body would carry its answers.
   */
  mode?: string;
  /** Root-relative links (`/x`) of `<a href>`; returns the app's URL. */
  rewriteLink?: (href: string) => string;
  /** The app's own change of the body (allow-list, artwork, …); its output is checked again. */
  transform?: (html: string, envelope: PageEnvelope) => string;
}

function rewrite(nodes: HtmlNode[], config: FoliwakeAppConfig, channel: ChannelName, rewriteLink?: (href: string) => string): void {
  const media = mediaRewriter(appOf(config), channel);
  for (const element of elements(nodes)) {
    const a = element.attribs;
    if (a.srcset !== undefined) a.srcset = media.srcset(a.srcset);
    if (a.src !== undefined) a.src = element.name === 'img' ? media.src(a.src, element.attribs.srcset) : media.url(a.src);
    if (a.poster !== undefined) a.poster = media.url(a.poster);
    if (a.href !== undefined) {
      const rewritten = media.url(a.href);
      if (rewritten !== a.href) a.href = rewritten;
      else if (rewriteLink && element.name === 'a' && a.href.startsWith('/') && !a.href.startsWith('//')) a.href = rewriteLink(a.href);
    }
  }
}

/**
 * The same-origin URL of the blocks module, or null without an entry.
 *
 * @param entry - The module inside the code release; default the config's `app.blocks.entry`.
 */
export function blocksUrlOf(
  config: FoliwakeAppConfig,
  channel: ChannelName,
  codeRelease: CodeReleaseId,
  entry: string | null = appOf(config).blocks.entry,
): { base: string; url: string } | null {
  if (!entry) return null;
  const base = `${appOf(config).proxies.code}${channel === 'preview' ? '/preview' : ''}/${codeRelease}/`;
  return { base, url: `${base}${entry}` };
}

/** The blocks a page mounts: the config's, or (version 3 without `app.blocks`) the ones its code release names. */
export function pageBlocksOf(
  config: FoliwakeAppConfig,
  envelope: PageEnvelope,
): { entry: string | null; major: number; eventPrefix: string } {
  const own = appOf(config).blocks;
  const named = envelope.blocks ?? null;
  if (!own.fromRelease || named === null) return { entry: own.entry, major: own.major, eventPrefix: own.eventPrefix };
  return { entry: named.entry, major: named.contract, eventPrefix: named.eventPrefix };
}

/** The React key of a prepared page: see `FoliwakePageData.identity`. */
function identityOf(envelope: PageEnvelope, mode: string | null, digest: string): string {
  const { site, channel, path, etag, codeRelease } = envelope;
  return [site, channel, path, etag ?? '', codeRelease, mode ?? '', digest].join('|');
}

/**
 * Per request, after the cache: check → rewrite media/links → transform → check again → serialise.
 *
 * @param envelope - What readEnvelope (or a cached copy of it) returned.
 * @returns The serialisable page for a client component (`preload` is empty; readPage of the Next package
 *   fills it). Throws FoliwakePageError('invalid') when the body or the transform's output is refused.
 */
export function preparePage(config: FoliwakeAppConfig, envelope: PageEnvelope, opts: PrepareOptions = {}): FoliwakePageData {
  const mode = opts.mode ?? null;
  if (mode !== null && (typeof mode !== 'string' || !MODE.test(mode))) throw new FoliwakePageError('invalid', `mode must be a token [a-z][a-z0-9-], at most 32 characters`);
  if (mode === 'exam') throw new FoliwakePageError('not_allowed', 'mode exam is not available (the origin does not strip answers yet)');
  const nodes = checkBody(envelope.html, envelope.path);
  rewrite(nodes, config, envelope.channel, opts.rewriteLink);
  let html = serialize(nodes);
  if (opts.transform) html = opts.transform(html, envelope);
  const final = checkBody(html, envelope.path); // a transform cannot add what the first check refused
  html = serialize(final);
  const named = pageBlocksOf(config, envelope);
  const blocks = blocksUrlOf(config, envelope.channel, envelope.codeRelease, named.entry);
  const contract = { major: named.major, eventPrefix: named.eventPrefix };
  // The digest covers what the browser mounts: the final prepared body (after the app's transform, so two
  // transforms of one envelope differ, and a missing ETag cannot collide) and every mount-defining setting.
  const digest = createHash('sha256')
    .update(JSON.stringify([html, blocks?.url ?? null, contract.major, contract.eventPrefix, envelope.htmlContract, envelope.lang]))
    .digest('base64url')
    .slice(0, 22);
  return {
    identity: identityOf(envelope, mode, digest),
    site: envelope.site,
    channel: envelope.channel,
    path: envelope.path,
    mode,
    html,
    title: firstHeading(final),
    codeRelease: envelope.codeRelease,
    htmlContract: envelope.htmlContract,
    lang: envelope.lang,
    blocks: componentNames(final),
    blocksUrl: blocks?.url ?? null,
    codeBase: blocks?.base ?? null,
    contract,
    preload: [],
  };
}

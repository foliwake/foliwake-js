// The steps of reading `<path>.plain.html` from an origin, shared by the cacheable read of a page (./page) and the
// read of its full version (./full-page): check the path, ask, refuse other statuses, check the answer.
import type { ChannelName, CodeReleaseId, PageEnvelope } from '@foliwake/blocks-contract/page';
import { BLOCKS_HEADER, parseBlocksHeader } from './blocks-header.js';
import { isLoopbackName, pageAllowed, type FoliwakeAppConfig } from './config.js';
import { CODE_ID_PATTERN, LIMITS, PAGE_PATH_MAX_LENGTH, PAGE_PATH_PATTERN } from './constants.js';
import { FoliwakePageError } from './errors.js';
import { checkBody } from './html.js';
import type { OriginClient, OriginRequestOptions } from './origin.js';
import { readLimited, TooLargeError } from './stream.js';

const HTML_CONTRACT = /^\d{1,4}$/;
const LANG = /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/;
const PAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const GENERATION = /^\d{1,15}$/;

/** The origin URL path of a page's body (`/` → `/index.plain.html`). */
export function plainPath(pagePath: string): string {
  return `${pagePath === '/' ? '/index' : pagePath}.plain.html`;
}

/** Refuses what is not a page path, and a path outside `app.pages`. */
export function checkPagePath(config: FoliwakeAppConfig, path: string): void {
  if (typeof path !== 'string' || path.length > PAGE_PATH_MAX_LENGTH || !PAGE_PATH_PATTERN.test(path)) {
    throw new FoliwakePageError('not_found', 'Not a page path.');
  }
  if (!pageAllowed(config, path)) {
    throw new FoliwakePageError('not_allowed', `${path} is outside app.pages in ${config.from}.`);
  }
}

/** The origin's answer to `<path>.plain.html`, whatever its status. No answer (in time) is an `origin` error. */
export async function requestPlainPage(
  client: OriginClient,
  channel: ChannelName,
  path: string,
  opts: Pick<OriginRequestOptions, 'headers' | 'cache'> = {},
): Promise<Response> {
  try {
    return await client.request(channel, plainPath(path), {
      ...opts,
      headers: { Accept: 'text/html', ...opts.headers },
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'FoliwakeConfigError') throw error;
    throw new FoliwakePageError('origin', `The ${channel} site did not answer.`, { cause: error });
  }
}

/** Drops a body that is not read, so that its connection is free again. */
export async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => {});
}

function statusError(status: number, channel: ChannelName, path: string): FoliwakePageError {
  if (status === 404) {
    return new FoliwakePageError('not_found', `${path} does not exist on the ${channel} site.`, { status });
  }
  if (status === 401 || status === 403) {
    const message = `The ${channel} site refused the credentials (HTTP ${status}).`;
    return new FoliwakePageError('unauthorized', message, { status });
  }
  return new FoliwakePageError('origin', `The ${channel} site answered HTTP ${status}.`, { status });
}

/** Throws for every status but 200 (a redirect too). */
export async function refuseStatus(response: Response, channel: ChannelName, path: string): Promise<void> {
  if (response.status === 200) return;
  await discardBody(response);
  throw statusError(response.status, channel, path);
}

function header(response: Response, name: string, pattern: RegExp, required = false): string | null {
  const value = response.headers.get(name);
  if (value === null) {
    if (required) throw new FoliwakePageError('invalid', `The origin answered without ${name}.`);
    return null;
  }
  if (!pattern.test(value)) throw new FoliwakePageError('invalid', `The origin answered an invalid ${name}.`);
  return value;
}

/** `X-Site-Generation` as a number: a non-negative integer, or null when the origin sent none. */
function generationOf(value: string | null): number | null {
  return value === null ? null : Number(value);
}

const NO_CODE_RELEASE = 'The origin answered without X-Code-Release: it is not a plain/2 Foliwake origin.';

function codeReleaseOf(response: Response, client: OriginClient, channel: ChannelName): CodeReleaseId {
  const value = response.headers.get('x-code-release');
  if (value === null) throw new FoliwakePageError('invalid', NO_CODE_RELEASE);
  if (CODE_ID_PATTERN.test(value)) return value as CodeReleaseId;
  if (value === 'local' && isLoopbackName(new URL(client.originOf(channel)).hostname)) return 'local';
  throw new FoliwakePageError('invalid', 'The origin answered an invalid X-Code-Release.');
}

async function readBytes(response: Response, channel: ChannelName, path: string): Promise<Uint8Array> {
  try {
    return await readLimited(response, LIMITS.body);
  } catch (error) {
    if (error instanceof TooLargeError) {
      throw new FoliwakePageError('too_large', `${path} is larger than ${LIMITS.body} bytes.`);
    }
    throw new FoliwakePageError('origin', `Reading ${path} from the ${channel} site failed.`, { cause: error });
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new FoliwakePageError('invalid', 'The body is not UTF-8.');
  }
}

/** The envelope of a 200 answer: its headers and its body, both checked. */
export async function envelopeOf(
  response: Response,
  asked: { client: OriginClient; site: string; channel: ChannelName; path: string },
): Promise<PageEnvelope> {
  const { client, site, channel, path } = asked;
  if (!/^text\/html\s*(;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await discardBody(response);
    throw new FoliwakePageError('invalid', 'The origin answered a body that is not text/html.');
  }
  const codeRelease = codeReleaseOf(response, client, channel);
  const htmlContract = header(response, 'x-html-contract', HTML_CONTRACT, true)!;
  const lang = header(response, 'content-language', LANG);
  const pageId = header(response, 'x-page-id', PAGE_ID);
  const generation = generationOf(header(response, 'x-site-generation', GENERATION));
  const etag = response.headers.get('etag');
  const blocks = parseBlocksHeader(response.headers.get(BLOCKS_HEADER));
  const html = decodeUtf8(await readBytes(response, channel, path));
  checkBody(html, path); // an invalid body is refused before anything caches it
  const keptEtag = etag && etag.length <= 200 ? etag : null;
  return { site, channel, path, html, codeRelease, htmlContract, lang, pageId, etag: keptEtag, generation, blocks };
}

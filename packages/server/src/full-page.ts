// The full version of a page with closed blocks, for an app server that has checked its own member: one signed grant
// for each request, and the full page or an error. Never the public page in its place. Nothing is cached here.
import type { PageEnvelope } from '@foliwake/blocks-contract/page';
import { checkEnvName, type FoliwakeAppConfig } from './config.js';
import { GRANT_RESULT_HEADER } from './constants.js';
import { FoliwakeConfigError, FoliwakeGrantError, FoliwakePageError } from './errors.js';
import type { OriginClient } from './origin.js';
import { checkPagePath, discardBody, envelopeOf, plainPath, refuseStatus, requestPlainPage } from './plain-page.js';
import { createPrivateKeyReader, signPathToken, type SigningKeySource } from './signing.js';

export {
  FoliwakeConfigError,
  FoliwakeGrantError,
  FoliwakePageError,
  type GrantErrorReason,
  type PageErrorDetails,
  type PageErrorKind,
} from './errors.js';

const GRANT_HEADER = 'X-Foliwake-Grant';
const SITE_HEADER = 'X-Foliwake-Site';

/** The longest grant that a site reads. */
const MAX_GRANT_LENGTH = 2048;

/** Seconds from now that a grant is valid. */
const GRANT_LIFETIME_SECONDS = 60;
/** `iat` is this much in the past: with the 5 s the server allows, the app's clock may be 10 s ahead. */
const GRANT_BACKDATED_SECONDS = 5;

const RIGHT = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
const MAX_RIGHT_LENGTH = 64;
const MAX_NAME_LENGTH = 128;

/** Options of `createFullPageReader`. They hold the NAME of the variable with the private key, never the key. */
export interface FullPageReaderOptions {
  /** The right the app has checked, as the site's code names it (`readers.right`), for example `club.read`. */
  right: string;
  /** The `issuer` that the Foliwake server lists for the site. */
  issuer: string;
  /** The key id (`kid`) that the public key is listed under. */
  kid: string;
  /** The NAME of the variable that holds the ES256 private key as JWK JSON text. */
  privateKeyEnv: string;
  /** Where the key is read, at each request; default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The clock of grants, in milliseconds (tests); default Date.now. */
  now?: () => number;
}

/**
 * `full`: the version for the holders of the right. `single`: the page has no closed blocks, and everybody gets this
 * one version. An app that expects a closed block can notice here that somebody removed it.
 */
export type FullPageVersion = 'full' | 'single';

/** The page as `preparePage` takes it, and which version it is. For one reader: never put it in a shared cache. */
export interface FullPageEnvelope extends PageEnvelope {
  version: FullPageVersion;
}

/** Reads full pages. */
export interface FullPageReader {
  /**
   * The full version of the live page at `path` (`/lessons/a`), read now with a grant of its own. Check the member
   * first: this does not know who reads. The root page is `/`, never `/index`. Throws FoliwakeGrantError when the
   * answer is not the full page (see `reason`), FoliwakePageError for every other failure (see `kind`, `retryable`), or
   * FoliwakeConfigError for a missing or wrong private key; it never falls back to the public page.
   */
  read(path: string): Promise<FullPageEnvelope>;
}

function checkName(value: unknown, option: string): void {
  if (typeof value === 'string' && value !== '' && value.length <= MAX_NAME_LENGTH) return;
  throw new FoliwakeConfigError(`createFullPageReader: give "${option}", 1 to ${MAX_NAME_LENGTH} characters.`);
}

function checkOptions(options: FullPageReaderOptions): void {
  const { right } = options;
  if (typeof right !== 'string' || right.length > MAX_RIGHT_LENGTH || !RIGHT.test(right)) {
    throw new FoliwakeConfigError(
      'createFullPageReader: "right" must be lower-case words joined by dots, such as "club.read".',
    );
  }
  checkName(options.issuer, 'issuer');
  checkName(options.kid, 'kid');
  checkEnvName(options.privateKeyEnv, 'createFullPageReader "privateKeyEnv"');
}

const keySourceOf = ({ privateKeyEnv, kid }: FullPageReaderOptions): SigningKeySource => ({
  variable: privateKeyEnv,
  kid,
  owner: 'The full-page reader',
  namedIn: 'createFullPageReader',
  settings: 'createFullPageReader',
});

/** A site answers its page `/index` at `/` too, and a grant cannot tell them apart: the one address here is `/`. */
function refuseRootAlias(path: string): void {
  if (path !== '/index') return;
  throw new FoliwakePageError('not_allowed', '/index is another name of the root page: read "/".');
}

const refusalMessages = {
  refused: (path: string, { issuer, kid }: FullPageReaderOptions) =>
    `The live site refused the grant for ${path}: it must list the public key "${kid}" with the issuer "${issuer}" ` +
    "for this site, and this server's clock must be right. The site's log names the reason.",
  'other-right': (path: string, { right }: FullPageReaderOptions) =>
    `${path} is closed by another right than "${right}".`,
};

/** A 403 with the site's word on the grant; one without it comes from a proxy or a restriction (refuseStatus). */
async function refuseGrantRefusal(response: Response, path: string, options: FullPageReaderOptions): Promise<void> {
  const result = response.headers.get(GRANT_RESULT_HEADER);
  if (response.status !== 403 || (result !== 'refused' && result !== 'other-right')) return;
  await discardBody(response);
  throw new FoliwakeGrantError(result, refusalMessages[result](path, options));
}

/** A server of several sites names the one that answered. */
async function refuseOtherSite(response: Response, site: string): Promise<void> {
  const answered = response.headers.get(SITE_HEADER);
  if (answered === null || answered === site) return;
  await discardBody(response);
  throw new FoliwakeGrantError('not-full', `The answer comes from another site than ${site} (${SITE_HEADER}).`);
}

/** The version a 200 names. Without that word it may be the public page, a proxy's page or a cached one. */
async function versionOf(response: Response, path: string): Promise<FullPageVersion> {
  const result = response.headers.get(GRANT_RESULT_HEADER);
  if (result === 'full' || result === 'single') return result;
  await discardBody(response);
  throw new FoliwakeGrantError(
    'not-full',
    `The live site answered ${path} without a valid ${GRANT_RESULT_HEADER}, so this may be the public page: the site ` +
      'has no keys for grants, its server is too old, or a proxy or cache in between changed the answer.',
  );
}

function refuseEmpty({ html, path }: PageEnvelope): void {
  if (html.trim() !== '') return;
  throw new FoliwakePageError('invalid', `The live site answered ${path} with an empty body.`, { status: 200 });
}

/**
 * A reader of full pages for one right. Options are checked and copied here: another right, issuer or `kid` needs
 * another reader. The private key is read at each `read`.
 *
 * @param config - The app's config; its `live` endpoint is read, and only paths of `app.pages`.
 * @param client - The origin client of the same config. It adds the endpoint's own credential, and its timeout holds.
 * @param given - The right, and who signs.
 */
export function createFullPageReader(
  config: FoliwakeAppConfig,
  client: OriginClient,
  given: FullPageReaderOptions,
): FullPageReader {
  const options = { ...given };
  checkOptions(options);
  const keySource = keySourceOf(options);
  const privateKeyOf = createPrivateKeyReader();
  const now = options.now ?? Date.now;

  async function grantFor(path: string): Promise<string> {
    const key = await privateKeyOf(keySource, options.env ?? process.env);
    const seconds = Math.floor(now() / 1000);
    const token = {
      audience: `reader:live:${config.site}`,
      iat: seconds - GRANT_BACKDATED_SECONDS,
      exp: seconds + GRANT_LIFETIME_SECONDS,
      claims: { path: plainPath(path), right: options.right },
    };
    const grant = await signPathToken(options, token, key);
    if (grant.length <= MAX_GRANT_LENGTH) return grant;
    throw new FoliwakeConfigError(
      `createFullPageReader: a grant would be longer than ${MAX_GRANT_LENGTH} characters; shorten "issuer" or "kid".`,
    );
  }

  async function read(path: string): Promise<FullPageEnvelope> {
    checkPagePath(config, path);
    refuseRootAlias(path);
    const headers = { [GRANT_HEADER]: await grantFor(path) };
    const response = await requestPlainPage(client, 'live', path, { headers, cache: 'no-store' });
    await refuseGrantRefusal(response, path, options);
    await refuseStatus(response, 'live', path);
    await refuseOtherSite(response, config.site);
    const version = await versionOf(response, path);
    const envelope = await envelopeOf(response, { client, site: config.site, channel: 'live', path });
    refuseEmpty(envelope);
    return { ...envelope, version };
  }

  return Object.freeze({ read });
}

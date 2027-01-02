// The origin client: the only place a credential value is read. The secret (a password, or the private key of
// a service token) is read from the named variable at each request (so a rotated secret takes effect without a
// restart), used for the Authorization header and nowhere else: never logged, never in an error message, never
// returned. A service token is signed for each request and never cached or reused.
import type { ChannelName } from '@foliwake/blocks-contract/page';
import { endpointOf, type BasicAuth, type FoliwakeAppConfig, type ServiceTokenAuth } from './config.js';
import { LIMITS } from './constants.js';
import { FoliwakeConfigError } from './errors.js';
import { createPrivateKeyReader, signPathToken, type SigningKey, type SigningKeySource } from './signing.js';

/** Seconds a service token lives: `exp = iat + 60`. Delivery accepts at most 120, with 5 s of clock skew. */
export const SERVICE_TOKEN_LIFETIME_SECONDS = 60;

/** Options of one origin request. */
export interface OriginRequestOptions {
  method?: 'GET' | 'HEAD';
  signal?: AbortSignal;
  /** Only these headers are sent (never a browser's). */
  headers?: Record<string, string>;
  /** The fetch cache mode; `no-store` for an answer that is meant for one reader. Absent: the runtime's default. */
  cache?: 'no-store';
}

/** Requests to the configured live and preview origins, with the credential added per request. */
export interface OriginClient {
  readonly config: FoliwakeAppConfig;
  /** The origin of a channel (for messages and loopback checks). */
  originOf(channel: ChannelName): string;
  /** GET/HEAD `<origin><path>`; `redirect: 'manual'`, 10 s timeout unless `signal` is given. */
  request(channel: ChannelName, path: string, opts?: OriginRequestOptions): Promise<Response>;
}

/** Options of `createOriginClient`. */
export interface OriginClientOptions {
  /** A fetch implementation (tests); default globalThis.fetch. */
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** The clock of service tokens, in milliseconds (tests); default Date.now. */
  now?: () => number;
}

function basicAuthorization(
  auth: BasicAuth,
  channel: ChannelName,
  config: FoliwakeAppConfig,
  env: NodeJS.ProcessEnv,
): string {
  const password = env[auth.passwordEnv];
  if (password === undefined || password === '') {
    throw new FoliwakeConfigError(
      `The ${channel} site needs the password in the environment variable ${auth.passwordEnv} ` +
        `(named in ${config.from}); it is not set on this server.`,
    );
  }
  return `Basic ${Buffer.from(`${auth.username}:${password}`, 'utf8').toString('base64')}`;
}

const keySourceOf = (auth: ServiceTokenAuth, channel: ChannelName, config: FoliwakeAppConfig): SigningKeySource => ({
  variable: auth.privateKeyEnv,
  kid: auth.kid,
  owner: `The ${channel} site`,
  namedIn: config.from,
  settings: 'the config',
});

/** The Authorization value of one request: a token for `path`, the exact path as it goes on the wire (no query). */
async function serviceTokenAuthorization(
  auth: ServiceTokenAuth,
  site: string,
  path: string,
  key: SigningKey,
  nowMs: number,
): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + SERVICE_TOKEN_LIFETIME_SECONDS;
  const token = await signPathToken(auth, { audience: `site:${site}`, iat, exp, claims: { path } }, key);
  return `Bearer ${token}`;
}

/**
 * The client for the config's origins. The secret is read from the environment at each request (a rotated
 * secret takes effect without a restart) and goes only into the Authorization header: `basic` sends the
 * password of `passwordEnv`; `service-token` signs a fresh token for the request's exact path with the
 * private key of `privateKeyEnv`.
 *
 * @param env - Where secrets are read (default `process.env`).
 */
export function createOriginClient(config: FoliwakeAppConfig, env: NodeJS.ProcessEnv = process.env, opts: OriginClientOptions = {}): OriginClient {
  const doFetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? LIMITS.timeoutMs;
  const now = opts.now ?? Date.now;
  const privateKeyOf = createPrivateKeyReader();

  async function authorization(channel: ChannelName, url: URL): Promise<string | null> {
    const { auth } = endpointOf(config, channel);
    if (!auth) return null;
    if (auth.type === 'basic') return basicAuthorization(auth, channel, config, env);
    const key = await privateKeyOf(keySourceOf(auth, channel, config), env);
    return serviceTokenAuthorization(auth, config.site, url.pathname, key, now());
  }

  return Object.freeze({
    config,
    originOf: (channel: ChannelName) => endpointOf(config, channel).origin,
    async request(channel: ChannelName, path: string, ropts: OriginRequestOptions = {}) {
      if (!path.startsWith('/') || path.startsWith('//')) throw new TypeError('origin path must be absolute');
      const { origin } = endpointOf(config, channel);
      // Parsed once: the token names the path exactly as this URL sends it.
      const url = new URL(`${origin}${path}`);
      const headers: Record<string, string> = { ...(ropts.headers ?? {}) };
      const auth = await authorization(channel, url);
      if (auth) headers.Authorization = auth;
      return doFetch(url.href, {
        method: ropts.method ?? 'GET',
        headers,
        redirect: 'manual',
        ...(ropts.cache ? { cache: ropts.cache } : {}),
        signal: ropts.signal ?? AbortSignal.timeout(timeoutMs),
      });
    },
  });
}

// The ES256 tokens this package signs for one path: the service token of a request (./origin) and the grant for the
// full version of a page (./full-page). The private key is read from its variable at each use and goes nowhere else:
// never logged, never in an error message, never returned.
import { SignJWT, importJWK, type JWK } from 'jose';
import { FoliwakeConfigError } from './errors.js';

export type SigningKey = Awaited<ReturnType<typeof importJWK>>;

/** Which variable holds a private key, and the words that name it in messages. */
export interface SigningKeySource {
  /** The NAME of the variable. */
  variable: string;
  /** The key id the public key is listed under. */
  kid: string;
  /** Who needs the key, for example "The live site". */
  owner: string;
  /** Where the variable is named, for example the config file. */
  namedIn: string;
  /** What names the `kid`, for example "the config". */
  settings: string;
}

const PRIVATE_KEY_SHAPE = 'an ES256 private key as JWK JSON text ({"kty": "EC", "crv": "P-256", "x", "y", "d"})';

function isEs256PrivateKey(key: unknown): key is Record<string, unknown> {
  if (key === null || typeof key !== 'object' || Array.isArray(key)) return false;
  const jwk = key as Record<string, unknown>;
  return jwk.kty === 'EC' && jwk.crv === 'P-256' && typeof jwk.d === 'string';
}

/**
 * The private key JWK in `text`, checked against the `kid` of the settings. `where` names the variable in
 * messages, which never contain the value or a parse error of it.
 */
function parsePrivateKey(text: string, source: SigningKeySource, where: string): JWK {
  let key: unknown;
  try {
    key = JSON.parse(text);
  } catch {
    throw new FoliwakeConfigError(`${where} is not valid JSON: it must be ${PRIVATE_KEY_SHAPE}.`);
  }
  if (!isEs256PrivateKey(key)) throw new FoliwakeConfigError(`${where} must be ${PRIVATE_KEY_SHAPE}.`);
  if (key.alg !== undefined && key.alg !== 'ES256') {
    throw new FoliwakeConfigError(`${where}: "alg" must be "ES256" when given.`);
  }
  if (key.kid !== undefined && key.kid !== source.kid) {
    const found = String(key.kid).slice(0, 128);
    throw new FoliwakeConfigError(
      `${where} has kid "${found}", but ${source.settings} names kid "${source.kid}": ` +
        'the delivery would look up the wrong public key.',
    );
  }
  return key as JWK;
}

/** Reads the private key of a source from an environment. */
export type PrivateKeyReader = (source: SigningKeySource, env: NodeJS.ProcessEnv) => Promise<SigningKey>;

/**
 * A reader of the private key in a variable's current text. The parsed key is kept for the same text only, so a
 * rotated value takes effect at the next request.
 */
export function createPrivateKeyReader(): PrivateKeyReader {
  let last: { text: string; kid: string; key: Promise<SigningKey> } | null = null;
  return async (source, env) => {
    const text = env[source.variable];
    const where = `${source.owner}'s signing key in ${source.variable} (named in ${source.namedIn})`;
    if (text === undefined || text === '') {
      throw new FoliwakeConfigError(
        `${source.owner} needs ${PRIVATE_KEY_SHAPE} in the environment variable ${source.variable} ` +
          `(named in ${source.namedIn}); it is not set on this server.`,
      );
    }
    if (last && last.text === text && last.kid === source.kid) return last.key;
    const key = parsePrivateKey(text, source, where);
    const imported = importJWK(key, 'ES256').catch(() => {
      throw new FoliwakeConfigError(`${where} could not be read as ${PRIVATE_KEY_SHAPE}.`);
    });
    last = { text, kid: source.kid, key: imported };
    imported.catch(() => {
      if (last?.key === imported) last = null;
    });
    return imported;
  };
}

/** What one token says besides who signed it. Times in seconds. */
export interface PathToken {
  audience: string;
  iat: number;
  exp: number;
  /** `path`, the exact path of the request as sent, and what else this kind of token names. */
  claims: { path: string; right?: string };
}

/** One signed token: ES256 with `kid`, and the claims `iss`, `aud`, `iat`, `exp` beside those of `token`. */
export function signPathToken(
  signer: { issuer: string; kid: string },
  token: PathToken,
  key: SigningKey,
): Promise<string> {
  return new SignJWT({ ...token.claims })
    .setProtectedHeader({ alg: 'ES256', kid: signer.kid, typ: 'JWT' })
    .setIssuer(signer.issuer)
    .setAudience(token.audience)
    .setIssuedAt(token.iat)
    .setExpirationTime(token.exp)
    .sign(key);
}

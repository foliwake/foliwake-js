// A stub Foliwake site with one page that has closed blocks (/lessons/a) and one without (/lessons/open). It checks
// grants with the public key as a real origin does: signature, key, issuer, site, path, right and times.
import { createLocalJWKSet, jwtVerify } from 'jose';
import { ISSUER, PUBLIC_KEY_SET, SITE } from './service-token-fixture.js';
import { CD, startStubOrigin } from './stub-origin.js';

export const RIGHT = 'club.read';
export const PUBLIC = '<h1>Light signals</h1><p>Join the club.</p>';
export const FULL = '<h1>Light signals</h1><p>For members only.</p>';
export const OPEN = '<h1>Open lesson</h1>';
export const RESULT = 'x-foliwake-grant-result';

export const PLAIN = {
  'content-type': 'text/html; charset=utf-8',
  'x-code-release': CD,
  'x-html-contract': '2',
  'x-foliwake-blocks': 'entry="scripts/blocks.js", contract=2, prefix="demo"',
};
const PRIVATE = { 'cache-control': 'private, no-store' };

const keys = createLocalJWKSet(JSON.parse(PUBLIC_KEY_SET));

/** What the site says of a grant for `path`: null when it is not valid there, else its right. */
async function rightOf(grant, path) {
  const expected = { issuer: ISSUER, audience: `reader:live:${SITE}`, algorithms: ['ES256'], clockTolerance: 5 };
  try {
    const { payload } = await jwtVerify(grant, keys, expected);
    const isInTime = payload.exp - payload.iat <= 120 && payload.iat <= Date.now() / 1000 + 5;
    const isForThis = payload.path === path && typeof payload.aud === 'string' && grant.length <= 2048;
    return isInTime && isForThis ? payload.right : null;
  } catch {
    return null;
  }
}

function forbid(res, result) {
  res.writeHead(403, { 'content-type': 'text/plain', ...PRIVATE, [RESULT]: result });
  res.end('Forbidden\n');
}

/** A page's route: with a grant the full version or a refusal, without one the public page. */
function pageRoute(path, { body, full = null }) {
  return async (req, res) => {
    const grant = req.headers['x-foliwake-grant'];
    if (grant === undefined) return res.writeHead(200, PLAIN).end(body);
    const right = await rightOf(grant, path);
    if (right === null) return forbid(res, 'refused');
    if (full !== null && right !== RIGHT) return forbid(res, 'other-right');
    const result = full === null ? 'single' : 'full';
    return res.writeHead(200, { ...PLAIN, ...PRIVATE, [RESULT]: result }).end(full ?? body);
  };
}

export const startGrantOrigin = (routes = {}) =>
  startStubOrigin({
    '/lessons/a.plain.html': pageRoute('/lessons/a.plain.html', { body: PUBLIC, full: FULL }),
    '/lessons/open.plain.html': pageRoute('/lessons/open.plain.html', { body: OPEN }),
    '/index.plain.html': pageRoute('/index.plain.html', { body: OPEN }),
    ...routes,
  });

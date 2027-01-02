// @foliwake/next/full-page in real Next apps: read for each request and never stored, and an error where Next would
// cache or prerender it. Slow (several builds), so only with FOLIWAKE_NEXT_SMOKE=1, like the example's own test.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { discoveryDoc } from './fixtures/discovery.js';
import { FULL, PLAIN, RESULT, startGrantOrigin } from './helpers/grant-origin.js';
import { nextApp, nextBuild, nextStart } from './helpers/next-app.js';
import { ISSUER, KID, SITE, current } from './helpers/service-token-fixture.js';

const SMOKE = process.env.FOLIWAKE_NEXT_SMOKE === '1';
const KEY = { CLUB_READER_KEY: JSON.stringify(current.privateJwk) };
const MEMBERS_TEXT = 'For members only';

const READER = `import { createFullPageReader } from '@foliwake/next/full-page';
export const readFull = createFullPageReader({
  right: 'club.read', issuer: '${ISSUER}', kid: '${KID}', privateKeyEnv: 'CLUB_READER_KEY',
});
`;

/** A page whose `Body` awaits \`read()\` and shows the HTML it gives. */
const pageOf = (read, { imports = '', config = '' } = {}) => `import { Suspense } from 'react';
import { readFull } from '../../lib/members';
${imports}
${config}
${read}
async function Body() {
  const page = await read();
  return <div dangerouslySetInnerHTML={{ __html: page.html }} />;
}
export default function Page() {
  return <Suspense fallback={null}><Body /></Suspense>;
}
`;

/** One render that reads the same page twice, in two components. */
const TWICE = `import { Suspense } from 'react';
import { readFull } from '../../lib/members';
async function Copy() {
  return <div dangerouslySetInnerHTML={{ __html: (await readFull('/lessons/numbered')).html }} />;
}
export default function Page() {
  return <Suspense fallback={null}><Copy /><Copy /></Suspense>;
}
`;

const MEMBERS_PAGE = `import { Suspense } from 'react';
import { cookies } from 'next/headers';
import { FoliwakeServerPage } from '@foliwake/next';
import { FoliwakePage } from '@foliwake/next/client';
import { readFull } from '../../../lib/members';
type Params = Promise<{ slug: string }>;
async function Lesson({ params }: { params: Params }) {
  const isMember = (await cookies()).get('role')?.value === 'member';
  const path = \`/lessons/\${(await params).slug}\`;
  const read = isMember ? { read: readFull } : {};
  return (
    <FoliwakeServerPage path={path} {...read} render={(page) => <FoliwakePage page={page} />} />
  );
}
export default function Page({ params }: { params: Params }) {
  return <Suspense fallback={null}><Lesson params={params} /></Suspense>;
}
`;

const ROUTE = `import { readFull } from '../../../lib/members';
export async function GET() {
  const { version, html } = await readFull('/lessons/a');
  return Response.json({ version, html });
}
`;

const PRIVATE_CACHE = "async function read() {\n  'use cache: private';\n  return readFull('/lessons/a');\n}";
const UNSTABLE_CACHE = {
  imports: "import { unstable_cache } from 'next/cache';",
  read: "const read = unstable_cache(() => readFull('/lessons/a'));",
};
const APP = {
  'lib/members.ts': READER,
  'app/members/[slug]/page.tsx': MEMBERS_PAGE,
  'app/always/page.tsx': pageOf("const read = () => readFull('/lessons/a');"),
  'app/twice/page.tsx': TWICE,
  'app/private-cache/page.tsx': pageOf(PRIVATE_CACHE),
  'app/unstable-cache/page.tsx': pageOf(UNSTABLE_CACHE.read, UNSTABLE_CACHE),
  'app/api/full/route.ts': ROUTE,
};

/** Apps that would keep a member's page for everybody, and what the build says. */
const MISTAKES = {
  'use-cache': {
    page: pageOf("async function read() {\n  'use cache';\n  return readFull('/lessons/a');\n}"),
    says: /used `connection\(\)` inside "use cache"/,
  },
  'force-static': {
    page: pageOf("const read = () => readFull('/lessons/a');", { config: "export const dynamic = 'force-static';" }),
    config: "import { withFoliwake } from '@foliwake/next/config';\nexport default withFoliwake({});\n",
    says: /A full page is for one reader: remove `dynamic = 'force-static'`/,
  },
};

const CLIENT_PAGE = `'use client';
import { readFull } from '../../lib/members';
export default function Page() {
  return <p>{typeof readFull}</p>;
}
`;

/** `text` as it is, and as it stands inside base64 at each of the three places a byte can have. */
function formsOf(text) {
  const inside = [0, 1, 2].map((offset) => {
    const encoded = Buffer.from(`${' '.repeat(offset)}${text}`).toString('base64');
    return encoded.slice(offset === 0 ? 0 : 4, -4);
  });
  return [text, ...inside];
}

/** Files under `dir` that hold `text`, plain or inside base64. */
async function filesWith(dir, text) {
  const forms = formsOf(text);
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const found = [];
  for (const entry of entries.filter((one) => one.isFile())) {
    const file = path.join(entry.parentPath, entry.name);
    const bytes = await readFile(file);
    if (forms.some((form) => bytes.includes(form))) found.push(file);
  }
  return found;
}

test('the search of the next test finds a text inside base64', () => {
  for (const before of ['', 'a', 'ab', 'abc']) {
    const stored = Buffer.from(`${before}${FULL}`).toString('base64');
    assert.ok(
      formsOf(MEMBERS_TEXT).some((form) => stored.includes(form)),
      before,
    );
  }
});

describe('the full page in Next', { skip: !SMOKE && 'set FOLIWAKE_NEXT_SMOKE=1' }, () => {
  let site;
  let env;
  const grants = () => site.requests.map(({ headers }) => headers['x-foliwake-grant']).filter(Boolean);
  before(async () => {
    let copies = 0;
    site = await startGrantOrigin({
      '/lessons/numbered.plain.html': (_req, res) => {
        copies += 1;
        res.writeHead(200, { ...PLAIN, [RESULT]: 'full' }).end(`<p>${MEMBERS_TEXT}, copy ${copies}.</p>`);
      },
      '/.well-known/foliwake.json': (_req, res) => {
        const doc = discoveryDoc({ site: SITE, live: { url: site.origin }, preview: null, media: null });
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(doc));
      },
    });
    env = { FOLIWAKE_URL: site.origin, NEXT_TELEMETRY_DISABLED: '1' };
  });
  after(() => site?.close());

  test('it is read for each request, for members only, and nothing of it is stored', async (t) => {
    const dir = await nextApp(t, 'good', APP);
    // Without the private key, since a build needs none; then with it, to look for it in what was built.
    for (const buildEnv of [env, { ...env, ...KEY }]) {
      const built = await nextBuild(buildEnv, dir);
      assert.equal(built.code, 0, built.output);
      assert.ok(!built.output.includes(current.privateJwk.d));
    }
    assert.deepEqual(await filesWith(path.join(dir, '.next'), current.privateJwk.d), []);
    assert.deepEqual(grants(), [], 'a build asks for no full page');
    const { origin, output } = await nextStart(t, { ...env, ...KEY }, dir);
    const visit = async (address, cookie = '') => {
      const response = await fetch(`${origin}${address}`, { headers: { cookie } });
      return { cached: response.headers.get('cache-control'), text: await response.text() };
    };

    for (const address of ['/members/a', '/always']) {
      for (let i = 0; i < 2; i += 1) {
        const before = grants().length;
        const member = await visit(address, 'role=member');
        assert.ok(member.text.includes(MEMBERS_TEXT), `${address}\n${output()}`);
        assert.match(member.cached, /no-store/, address);
        assert.equal(grants().length, before + 1, `${address} is read again`);
      }
    }
    const guest = await visit('/members/a');
    assert.ok(guest.text.includes('Join the club') && !guest.text.includes(MEMBERS_TEXT), 'a guest after members');
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(JSON.parse((await visit('/api/full')).text), { version: 'full', html: FULL });
    }
    assert.equal(grants().length, 6);
    assert.equal(new Set(grants()).size, 6, 'each with a grant of its own');

    const copiesIn = (text) => [...new Set([...text.matchAll(/, copy (\d+)/g)].map(([, copy]) => copy))];
    const numbered = '/members/numbered';
    const together = await Promise.all(Array.from({ length: 8 }, () => visit(numbered, 'role=member')));
    const seen = together.map(({ text }) => copiesIn(text));
    assert.ok(seen.every(({ length }) => length === 1));
    assert.equal(new Set(seen.flat()).size, 8, 'members at the same moment do not share an answer');
    assert.equal(copiesIn((await visit('/twice')).text).length, 2, 'two reads in one render are two requests');
    assert.equal(new Set(grants()).size, 16);

    // A build can pass with these two, since the page waits for a request; then each request fails.
    const refusals = {
      '/private-cache': /used `connection\(\)` inside "use cache: private"/,
      '/unstable-cache': /used `connection\(\)` inside a function cached with `unstable_cache\(\)`/,
    };
    for (const [address, says] of Object.entries(refusals)) {
      assert.ok(!(await visit(address, 'role=member')).text.includes(MEMBERS_TEXT), address);
      assert.match(output(), says);
    }
    assert.equal(grants().length, 16, 'a cache function asks for nothing');
    assert.ok(!output().includes(current.privateJwk.d), 'the log has no key');

    assert.deepEqual(await filesWith(path.join(dir, '.next'), MEMBERS_TEXT), []);
    assert.deepEqual(await filesWith(path.join(dir, '.next'), current.privateJwk.d), []);
    const inBrowser = path.join(dir, '.next/static');
    assert.deepEqual(await filesWith(inBrowser, 'X-Foliwake-Grant'), [], 'no code of it goes to the browser');
  });

  for (const [name, { page, config, says }] of Object.entries(MISTAKES)) {
    test(`a build with the mistake ${name} fails, and asks for nothing`, async (t) => {
      const before = grants().length;
      const files = { 'lib/members.ts': READER, 'app/wrong/page.tsx': page };
      if (config) files['next.config.ts'] = config;
      const dir = await nextApp(t, name, files);
      const { code, output } = await nextBuild({ ...env, ...KEY }, dir);
      assert.notEqual(code, 0, output);
      assert.match(output, says);
      assert.equal(grants().length, before);
    });
  }

  test('a client component cannot import it', async (t) => {
    const dir = await nextApp(t, 'client', { 'lib/members.ts': READER, 'app/wrong/page.tsx': CLIENT_PAGE });
    const { code, output } = await nextBuild({ ...env, ...KEY }, dir);
    assert.notEqual(code, 0, output);
    assert.match(output, /server-only/);
  });
});

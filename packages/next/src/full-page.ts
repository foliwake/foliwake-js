// @foliwake/next/full-page: the full version of a live page for a member the app has checked, read for each request.
// It is for one reader, so it must never come from a cache or be prerendered: `connection()` is first, which makes the
// page dynamic and throws inside 'use cache', 'use cache: private' and unstable_cache.
import 'server-only';
import { headers } from 'next/headers.js';
import { connection } from 'next/server.js';
import {
  createFullPageReader as createServerReader,
  type FullPageEnvelope,
  type FullPageReaderOptions,
} from '@foliwake/server/full-page';
import { foliwakeConfig, originClient } from './server.js';

export {
  FoliwakeConfigError,
  FoliwakeGrantError,
  FoliwakePageError,
  type FullPageEnvelope,
  type FullPageReaderOptions,
  type FullPageVersion,
  type GrantErrorReason,
  type PageErrorKind,
} from '@foliwake/server/full-page';

/** Reads the full version of the live page at a path (`/lessons/a`); fits `read` of `<FoliwakeServerPage>`. */
export type ReadFullPage = (path: string) => Promise<FullPageEnvelope>;

/**
 * Waits for a request, or throws. A route with `dynamic = 'force-static'` passes `connection()` while it is built;
 * there are no request headers then.
 */
async function requireRequest(): Promise<void> {
  await connection();
  if ((await headers()).keys().next().done) {
    throw new Error("A full page is for one reader: remove `dynamic = 'force-static'` from the route that reads it.");
  }
}

/**
 * A reader of the full version of pages with closed blocks: `createFullPageReader` of `@foliwake/server/full-page`
 * with this app's config. Check the member first, for each request. Each read signs a grant of its own and asks the
 * live site; the answer is the full page or an error, never the public page. Inside a cache function of Next it throws.
 *
 * @param options - The right the app has checked, and who signs: `right`, `issuer`, `kid`, `privateKeyEnv`.
 */
export function createFullPageReader(options: FullPageReaderOptions): ReadFullPage {
  const reader = createServerReader(foliwakeConfig(), originClient(), options);
  return async (path) => {
    await requireRequest();
    return reader.read(path);
  };
}

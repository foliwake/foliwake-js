// Site chrome: the header and footer every page of a site shares, written by authors as ordinary content
// pages (site.yaml `chrome`). The engine composes the body of each fragment page around every page's <main>.
// The same path rule as the engine's (site-chrome.ts there), so a site checked here passes there.
//
//   chrome:
//     header: /nav       # the page whose body is every page's <header>
//     footer: /footer    # the page whose body is every page's <footer>
import { PATH_MAX_LENGTH, PATH_PATTERN } from './constants.js';

/** The landmarks a site's chrome can fill, in document order around <main>. */
export const CHROME_SLOTS = ['header', 'footer'] as const;
export type ChromeSlot = (typeof CHROME_SLOTS)[number];

/** site.yaml `chrome`: the fragment page path of each slot the site fills. */
export type SiteChrome = Partial<Record<ChromeSlot, string>>;

/** Why `value` cannot name a fragment page (null: it can): a normalized page path other than `/`. */
export function chromePathProblem(value: unknown): string | null {
  if (typeof value !== 'string') return 'must be a page path such as /nav';
  if (value === '/') return 'cannot be the root page /';
  const isPagePath = value.length <= PATH_MAX_LENGTH && PATH_PATTERN.test(value);
  return isPagePath ? null : 'is not a page path (lowercase segments such as /nav or /site/footer)';
}

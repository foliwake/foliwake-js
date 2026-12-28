// `foliwake release diff`: what the command answers, and its exit code. The facts are the server's (read-diff.ts); this
// adds the addresses of the site and how to publish (publish-step.ts).
import { failureOf } from '../command-error.js';
import type { CoreCaller } from '../core-types.js';
import { type AskedPage, findPage, narrowedTo } from './one-page.js';
import { type PublishStep, publishStep } from './publish-step.js';
import { type WholeDiff, readDiff, withCurrentPreview } from './read-diff.js';

/** Where the site is open on each channel; null: it has no address there, or the server did not tell. */
export interface Addresses {
  preview: string | null;
  live: string | null;
}

/** What `--json` prints. */
export interface ReleaseDiff extends WholeDiff {
  site: string;
  addresses: Addresses;
  /** With `--page`: `detail.pages` and the warnings are about this page alone. */
  page: AskedPage | null;
  publish: PublishStep;
}

export interface DiffRequest {
  site: string;
  /** `--page`: an address or an ID. */
  page: string | undefined;
  isLinked: boolean;
}

const addressOf = (url: string | undefined): string | null => (url === undefined || url === '-' ? null : url);

/** The comparison does not depend on the addresses: a server that refuses the list of sites leaves them out. */
async function addressesOf(core: CoreCaller, site: string): Promise<Addresses> {
  try {
    const { sites } = await core.sites.list();
    const own = sites.find(({ id }) => id === site);
    return { preview: addressOf(own?.previewUrl), live: addressOf(own?.liveUrl) };
  } catch (error) {
    const { category } = (await failureOf(error)).coreError;
    if (category === 'forbidden') return { preview: null, live: null };
    throw error;
  }
}

export async function releaseDiff(core: CoreCaller, { site, page, isLinked }: DiffRequest): Promise<ReleaseDiff> {
  const { diff, asked } = await withCurrentPreview(core, site, async (preview) => {
    const about = { site, preview };
    const whole = await readDiff(core, about);
    const found = page === undefined ? null : await findPage(core, about, whole, page);
    return { diff: whole, asked: found };
  });
  const shown = asked === null ? diff : narrowedTo(diff, asked);
  const publish = publishStep(diff, isLinked);
  return { site, ...shown, addresses: await addressesOf(core, site), page: asked, publish };
}

/** 0: compared. 1: in part only. 2, when asked for: compared, with warnings. */
export function exitOf({ detail }: ReleaseDiff, withWarnings: boolean): number {
  if (!detail.complete) return 1;
  return withWarnings && detail.warnings.length > 0 ? 2 : 0;
}

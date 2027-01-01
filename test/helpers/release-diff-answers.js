// Answers of `channels.changes` with `detail` for the tests of `foliwake release diff`, shaped as
// @foliwake/core-contract declares them (docs/contracts/release-diff.md of the engine).
import * as answers from '../fixtures/cli-answers.js';

export const SITE = 'my-site';
export const PREVIEW = `sr_${'1'.repeat(32)}`;
export const NEXT_PREVIEW = `sr_${'2'.repeat(32)}`;
export const LIVE = answers.SR;
export const LIVE_CODE = answers.CD;
export const NEW_CODE = `cd_${'d'.repeat(32)}`;

const releaseOf = (id, generation, code) => ({
  id,
  generation,
  at: answers.AT,
  code,
  htmlContract: 3,
  codeRevisions: ['git:0123abc'],
  sources: [{ id: 'content', snapshot: `ss_${generation}`, revision: 'r7' }],
});

export const RELEASES = { preview: releaseOf(PREVIEW, 9, LIVE_CODE), live: releaseOf(LIVE, 7, LIVE_CODE) };

export const PAGES_ONLY = { code: 'pages-only', newCode: null, onlyLive: 'stay', blocked: [] };
export const PAGES_AND_CODE = { ...PAGES_ONLY, code: 'pages-and-code', newCode: NEW_CODE };
export const CODE_WAITS = { ...PAGES_ONLY, code: 'code-waits', newCode: NEW_CODE };

const NO_ITEMS = { state: 'compared', details: 'shown', count: 0, changes: [] };

/** The difference of a page: only its text, unless a test says more. */
export const differenceOf = ({ items = [], files = [], ...rest } = {}) => ({
  sameInputs: false,
  items: { ...NO_ITEMS, count: items.length, changes: items },
  files: { ...NO_ITEMS, count: files.length, changes: files },
  pictureFiles: 'same',
  other: 'differs',
  ...rest,
});

export const at = (version, places = 1) => ({ version, places });

/** A changed item of Media; `name`: its path in Media now, null when Media has it no more. */
export const itemOf = (name, change, { live = [], preview = [], replaced = null, kind = 'image', item = 'it_1' }) => ({
  item,
  kind,
  change,
  live,
  preview,
  replaced,
  now: name === null ? null : { title: name, path: name, version: 3 },
});

const SHAPES = {
  new: { livePath: null, difference: null },
  'live-only': { difference: null },
};

export const pageOf = (id, change, { path = `/${id}`, ...rest } = {}) => ({
  id,
  path,
  title: null,
  change,
  livePath: path,
  livePathTakenBy: null,
  shared: null,
  difference: differenceOf(),
  ...SHAPES[change],
  ...rest,
});

const SENT = new Set(['new', 'changed', 'moved']);

/** One whole answer: the top level follows from the pages, as the engine makes it. */
export function changesOf(pages, detail = {}) {
  const sent = pages.filter(({ change }) => SENT.has(change));
  const onlyLive = pages.filter(({ change }) => change === 'live-only');
  return {
    preview: PREVIEW,
    live: LIVE,
    pages: sent.map(({ id, path, change }) => ({ id, path, change: change === 'new' ? 'new' : 'changed' })),
    onlyLive: onlyLive.map(({ id, path }) => ({ id, path })),
    detail: {
      releases: RELEASES,
      sameCode: true,
      publication: PAGES_ONLY,
      warnings: [],
      complete: true,
      partsKnown: true,
      addressesGone: [],
      names: 'read',
      marks: null,
      total: pages.length,
      pages,
      cursor: null,
      ...detail,
    },
  };
}

/** The status of the site while `preview` is its preview. */
export const statusWith = (preview) => ({
  ...answers.siteStatus,
  preview: preview === null ? null : { ...answers.siteStatus.live, generation: 9, site_release: preview },
});

/** A page as `pages.list` answers it. */
export const listedPage = (id, path = `/${id}`) => ({ id, path, livePath: path, status: 'same' });

/** An answer of `pages.list` about the compared releases. */
export const listOf = (pages, rest = {}) => ({ preview: PREVIEW, live: LIVE, pages, cursor: null, ...rest });

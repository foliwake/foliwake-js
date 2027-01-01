// What a server says of the sitemap of a site whose code asks for one (`sitemap` in site.yaml): in the result of a
// publication, release, rollback or preview, and in the status of the site. A server from before the sitemap of
// site.yaml sends none of it, and then nothing is said.
import type { OperationResult, SiteStatus } from '../core-types.js';

/** What a result says of the sitemap: its address and how many addresses it lists, or why there is none. */
export type SitemapReport = NonNullable<OperationResult['sitemap']>;
type Report = SitemapReport;
type LiveSitemap = NonNullable<NonNullable<SiteStatus['live']>['sitemap']>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const addresses = (count: number): string => `${count} ${count === 1 ? 'address' : 'addresses'}`;

/** The sitemap in a stored result of any operation; null: it has none, or not in the form this command knows. */
export function sitemapIn(result: unknown): Report | null {
  const report = isRecord(result) ? result.sitemap : null;
  if (!isRecord(report) || typeof report.target !== 'string' || typeof report.urls !== 'number') return null;
  return report as Report;
}

function changesText(changes: Report['changes']): string {
  if (!changes) return '';
  return ` Against live: ${changes.added} would come, ${changes.removed} would go.`;
}

function noSitemap({ none, why }: Report, message: string | null | undefined): string | null {
  // The server says the reason in its message too: once is enough where that message is shown.
  if (why && message?.includes(why)) return null;
  return `No sitemap: ${why ?? none}${/[.!?]$/.test(why ?? '') ? '' : '.'}`;
}

/**
 * One line about the sitemap of a result; null: nothing to say. `message`: the text of the server that is printed
 * beside it, which may give the reason already.
 */
export function sitemapLine(result: unknown, message?: string | null): string | null {
  const report = sitemapIn(result);
  if (report === null) return null;
  const changes = changesText(report.changes);
  if (report.none !== null) {
    const reason = noSitemap(report, message);
    return reason === null ? changes.trim() || null : `${reason}${changes}`;
  }
  return `Sitemap ${report.target}: ${addresses(report.urls)}.${changes}`;
}

/** Why a site whose code asks for a sitemap has none, as the status names it. */
const NO_SITEMAP: Readonly<Record<string, string>> = {
  'no-address': 'the site has no live address (liveUrl); set it and publish any page',
  closed: 'the site code closes it (a deny of access.yaml, or no access.yaml where a Worker delivers the site)',
  'no-pages': 'no page may be listed',
  off: 'the last rollback went on without it; publish any page again',
  'address-changed': 'the live address changed since the last release; publish any page again',
};

/** The row of `site status`; none: the code of live asks for no sitemap, or the server does not tell. */
export function statusSitemapLines(sitemap: LiveSitemap | null | undefined): string[] {
  if (!sitemap) return [];
  if (sitemap.none === null) return [`Sitemap    ${sitemap.target} · ${addresses(sitemap.urls)}`];
  return [`Sitemap    none at ${sitemap.target}: ${NO_SITEMAP[sitemap.none] ?? sitemap.none}`];
}

import type { CoreCaller, Operation } from '../core-types.js';
import type { ConnectIO } from '../connect.js';
import { oneLine } from '../lib/plain-text.js';
import { list } from './read.js';
import { type TableReport, checkTable, refreshTable, resultOf } from './review.js';
import { countOf, countsOf, location } from './display.js';

export function tableWarning(report: TableReport, io: ConnectIO) {
  if (!report.accepted) {
    const reason = report.message ? ' ' + oneLine(report.message) : '';
    io.err(`The redirect table was refused.${reason} ${checkTable} ${refreshTable}`);
  } else if (report.omitted) {
    io.err(`The preview left out ${countOf(report.omitted, 'redirect row')}. ${checkTable}`);
  }
}

export async function refresh(
  core: CoreCaller,
  site: string,
  pages: string[],
  io: ConnectIO,
  wait: (core: CoreCaller, operation: Operation) => Promise<Operation>,
) {
  const { preview } = await list(core, { site, channel: 'preview', limit: 1 }, false);
  io.out("Refreshing redirects from the server's selected sources. No local files are sent.");
  const request = { site, pages, expect: { preview }, includeRedirects: true };
  const operation = await wait(core, await core.channels.preview(request));
  const result = resultOf(operation);
  const report = result?.redirects;
  if (operation.state !== 'succeeded' || !result?.siteRelease) {
    io.err(oneLine(operation.error?.message ?? result?.message ?? 'The server did not confirm the preview.'));
    if (report && !report.accepted) tableWarning(report, io);
    return { exit: 1, operation };
  }
  const siteRelease = result.siteRelease;
  io.out(oneLine(`Preview ${siteRelease} is ready.`));
  const version = (await core.sites.status({ site }).catch(() => null))?.previewVersion;
  const inputs = version?.site_release === siteRelease ? version.inputs : undefined;
  if (!inputs || !Object.keys(inputs).length) io.err('No source snapshot was reported for this preview.');
  for (const [source, input] of Object.entries(inputs ?? {}))
    io.out(oneLine(`Source ${source}, snapshot ${input.snapshot}`));
  if (report) {
    io.out(`Redirects, ${countsOf(report)}`);
    for (const example of report.examples) io.out(oneLine(`  ${location(example.at)}. ${example.fix}`));
    tableWarning(report, io);
  } else io.err(`The server did not confirm a redirect table. ${checkTable}`);
  return { exit: report?.accepted ? 0 : 1, operation, siteRelease, inputs };
}

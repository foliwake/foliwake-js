// `foliwake asset export <folder>`: the pictures of the media catalog as files, with a list of what they are
// (media/export-pictures.ts). It only reads the site.
import { Args, Flags } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import { type ExportReport, emptyExport, exportPictures } from '../../media/export-pictures.js';
import { isItemPath } from '../../media/names.js';
import { exportLines, fetchLine, missingLine } from '../../render/media-copy.js';

export default class AssetExport extends AssetCommand {
  static summary = 'Save the pictures of the media catalog as files, with a list of their names, texts and tags';

  static description =
    'Writes the original of the current version of each item as `<folder>/<name>.<ext>`, and `_media.json`: a list ' +
    'with name, title, alt texts, tags, former names, version and SHA-256 of each. Every file is checked against the ' +
    'SHA-256 of the catalog. Run it again to go on after a stop or to bring the folder up to date: a file that is ' +
    'there is not fetched again. A file that the export did not write, or that was changed since, is never replaced. ' +
    '`foliwake asset import` puts the pictures into a site. Exits 1 when a picture could not be had.';

  static examples = [
    '<%= config.bin %> asset export ../pictures-backup',
    '<%= config.bin %> asset export signs-backup --under signs --all-versions',
  ];

  static args = {
    folder: Args.string({ description: 'where to write; made when it is not there', required: true }),
  };

  static flags = {
    ...AssetCommand.targetFlags,
    under: Flags.string({ description: 'only the items below this folder of the catalog' }),
    'all-versions': Flags.boolean({ description: 'also the earlier versions, below `<folder>/_versions/`' }),
  };

  async run(): Promise<ExportReport> {
    const { args, flags } = await this.parse(AssetExport);
    const under = flags.under?.replace(/\/+$/, '') ?? null;
    if (under !== null && !isItemPath(under)) throw new UsageError(`${flags.under} is no folder of the catalog.`);
    const { openFolder } = await import('../../media/export-folder.js');
    const catalog = await this.catalog(flags);
    const { origin: server, site } = catalog.files;
    const root = await openFolder(args.folder, { make: true });
    const scope = { server, site, under, allVersions: flags['all-versions'] ?? false };
    const report = emptyExport(scope, root);
    this.report = report;
    try {
      await exportPictures(catalog, root, scope, report, (...toFetch) => this.say(fetchLine(report, ...toFetch)));
    } finally {
      this.transfersDone();
      for (const missing of report.missing) this.say(missingLine(missing));
    }
    for (const line of exportLines(report)) this.log(line);
    if (report.missing.length > 0) process.exitCode = 1;
    return report;
  }
}

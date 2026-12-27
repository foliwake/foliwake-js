// `foliwake asset export <folder>`: a copy of the pictures of the media catalog in a new folder, with a list of what
// they are (media/export-pictures.ts). It only reads the site.
import { Args, Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import { type ExportReport, emptyExport, exportPictures } from '../../media/export-pictures.js';
import { exportLines, fetchLine } from '../../render/media-copy.js';

export default class AssetExport extends AssetCommand {
  static summary = 'Copy the pictures of the media catalog into a new folder, with a list of their names and texts';

  static description =
    'The folder gets the original of the current version of each item as `<name>.<ext>`, and `_media.json` with ' +
    'name, title, alt texts, tags, former names and SHA-256 of each. It must not exist yet: the work is done in ' +
    '`<folder>.unfinished`, which gets the name when every picture is there and checked, or, with --accept-missing, all but ' +
    'those the server lost. After a stop the same command goes on in it. Exits 1 when the export is not finished.';

  static examples = ['<%= config.bin %> asset export ../pictures-2026-12-27'];

  static args = { folder: Args.string({ description: 'the new folder', required: true }) };

  static flags = {
    ...AssetCommand.targetFlags,
    'accept-missing': Flags.boolean({
      description: 'finish without the pictures the server does not have any more; the list marks them',
    }),
  };

  async run(): Promise<ExportReport> {
    const { args, flags } = await this.parse(AssetExport);
    const catalog = await this.catalog(flags);
    const report = emptyExport(catalog.files, args.folder);
    this.report = report;
    const onFetch = (pictures: number, bytes: number) => this.say(fetchLine(pictures, bytes));
    const options = { acceptMissing: flags['accept-missing'] ?? false, onFetch };
    await exportPictures(catalog, report, options).finally(() => this.transfersDone());
    for (const line of exportLines(report)) report.finished ? this.log(line) : this.say(line);
    if (!report.finished) process.exitCode = 1;
    return report;
  }
}

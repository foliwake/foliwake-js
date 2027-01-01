import { Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import { ITEM_KINDS } from '../../media/item-kinds.js';
import type { UnreferencedReport } from '../../media/unreferenced.js';
import { requireEngineFor, workingFlags } from '../../working-flags.js';

export default class AssetUnused extends AssetCommand {
  static summary =
    'Items of the media catalog that no checked page names (live, the preview, the working files here), largest first';

  static description =
    'The server tells the items that no page of the live site and the preview shows. Those that the working files of ' +
    'the project here name are left out, also by a former name or ~<id>; only the Foliwake engine on this computer ' +
    'reads them, and the project must be linked to the site. The largest item comes first. The answer says which ' +
    'pages were checked and what was not looked at: it is no list of items that may be deleted. Nothing is changed. ' +
    'Exits 0 when all of these pages were read, whatever the list holds. Exits 1 when some were not, when the site ' +
    'has no pages, or when there are more items than one answer holds.';

  static examples = [
    '<%= config.bin %> asset unused',
    '<%= config.bin %> asset unused --folder signs --type image',
    '<%= config.bin %> asset unused --json',
  ];

  static flags = {
    ...AssetCommand.targetFlags,
    ...workingFlags,
    folder: Flags.string({ description: 'only items below this folder, subfolders included' }),
    type: Flags.option({
      description: 'only items of this kind; file: one that is only downloaded',
      options: ITEM_KINDS,
    })(),
    tag: Flags.string({
      description: 'only items with this tag (several: with all of them)',
      multiple: true,
      multipleNonGreedy: true,
    }),
  };

  async run(): Promise<UnreferencedReport> {
    const { flags } = await this.parse(AssetUnused);
    requireEngineFor(flags);
    const { askUnused, unreferenced } = await import('../../media/unreferenced.js');
    const { workingNames } = await import('../../media/working-uses.js');
    const { unreferencedLines } = await import('../../render/unreferenced.js');
    const catalog = await this.catalog(flags);
    const answer = await askUnused(catalog, { folder: flags.folder, kind: flags.type, tags: flags.tag });
    const working = await workingNames({ origin: catalog.files.origin, site: catalog.site }, flags);
    const report = await unreferenced(catalog, answer, working);
    for (const line of unreferencedLines(report)) this.log(line);
    if (!report.complete) process.exitCode = 1;
    return report;
  }
}

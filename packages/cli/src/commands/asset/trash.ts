import { Args } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import type { Catalog, MediaItem } from '../../media/add-picture.js';
import type { SiteUses } from '../../media/usage.js';

export default class AssetTrash extends AssetCommand {
  static summary = 'Put a picture of the media catalog in the trash; asset restore takes it out again';

  static description =
    'A picture in the trash is in no list and no page can newly show it. Nothing of it is removed: it keeps its ' +
    'names and versions, and no other picture can have them. The server refuses while a page of the live site or ' +
    'the preview shows it, and names pages. Afterwards the working files here that still name it are listed, when ' +
    'the Foliwake engine is on this computer. `asset ls --trash` lists the trash.';

  static examples = ['<%= config.bin %> asset trash signs/left-arm', '<%= config.bin %> asset ls --trash'];

  static args = { name: Args.string({ description: "the item's name, a former name, or ~<id>", required: true }) };

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetTrash);
    const catalog = await this.catalog(flags);
    const { core, site } = catalog;
    const { changeOnce, readOnce } = await import('../../media/requests.js');
    const { restoreCommand } = await import('../../media/restore-command.js');
    const { isTrashed } = await import('../../media/trash.js');
    const found = await readOnce(() => core.media.get({ site, item: args.name }));
    const { id, rev } = found;
    if (isTrashed(catalog, found)) {
      this.log(`${found.path} is in the trash already.`); // so a second run, after a lost answer, is no error
      return found;
    }
    const trash = (request: string) => core.media.trash({ site, request, item: `~${id}`, rev });
    const { item } = await changeOnce(catalog, trash);
    // What was done, not what is so: the answer of a repeated request is of the moment it was applied.
    this.log(`Put ${item.path} in the trash. To take it out: ${restoreCommand(item.path, catalog.files)}`);
    await this.sayWorkingUses(catalog, item);
    return item;
  }

  /** The working files of the project here that still name the picture: the server cannot know them. */
  private async sayWorkingUses({ files, site }: Catalog, item: MediaItem): Promise<void> {
    const { workingNames } = await import('../../media/working-uses.js');
    const { usageOf } = await import('../../media/usage.js');
    const { notReadLines, usedLines } = await import('../../render/usage.js');
    const names = await workingNames({ origin: files.origin, site }, { config: undefined, content: undefined });
    const nowhere: SiteUses = { state: 'told', live: null, preview: null, total: 0, pages: [] };
    const lines = usedLines(usageOf(item.path, item, nowhere, names));
    if (lines.length > 0) this.say('Working files here still name it, and cannot be previewed until it is restored:');
    for (const line of [...lines, ...notReadLines(names)]) this.say(line);
  }
}

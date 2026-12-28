import { Args } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import { referenceOf } from '../../media/add-item.js';

export default class AssetRestore extends AssetCommand {
  static summary = 'Take an item out of the trash of the media catalog, with its names and versions';

  static examples = ['<%= config.bin %> asset restore signs/left-arm'];

  static args = { name: Args.string({ description: "the item's name, a former name, or ~<id>", required: true }) };

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetRestore);
    const catalog = await this.catalog(flags);
    const { core, site } = catalog;
    const { changeOnce, readOnce } = await import('../../media/requests.js');
    const { isTrashed } = await import('../../media/trash.js');
    const found = await readOnce(() => core.media.get({ site, item: args.name }));
    const { id, rev } = found;
    if (!isTrashed(catalog, found)) {
      this.log(`${found.path} is not in the trash.`); // so a second run, after a lost answer, is no error
      return { ...found, reference: referenceOf(found) };
    }
    const restore = (request: string) => core.media.restore({ site, request, item: `~${id}`, rev });
    const { item } = await changeOnce(catalog, restore);
    this.log(`Took ${item.path} out of the trash, at version ${item.current}.`);
    const reference = referenceOf(item);
    this.log(`  ${reference}`);
    return { ...item, reference };
  }
}

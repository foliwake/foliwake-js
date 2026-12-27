import { Args } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';

export default class AssetMv extends AssetCommand {
  static summary = 'Rename or move an item of the media catalog; its old name still finds it';

  static examples = ['<%= config.bin %> asset mv signs/left-arm maneuvers/left-arm'];

  static args = {
    name: Args.string({ description: "the item's name, a former name, or ~<id>", required: true }),
    to: Args.string({ description: 'its new name', required: true }),
  };

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetMv);
    const catalog = await this.catalog(flags);
    const { core, site } = catalog;
    const { changeOnce, readOnce } = await import('../../media/requests.js');
    const found = await readOnce(() => core.media.get({ site, item: args.name }));
    const { id, rev, path } = found;
    if (path === args.to) {
      this.log(`${path} has this name already.`); // so a second run, after a lost answer, is no error
      return found;
    }
    const move = (request: string) => core.media.move({ site, request, item: `~${id}`, rev, to: args.to });
    const { item } = await changeOnce(catalog, move);
    this.log(`Renamed ${path} to ${args.to}; the old name still finds it.`);
    return item;
  }
}

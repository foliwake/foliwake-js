import { Args } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import { referenceOf } from '../../media/add-picture.js';
import { itemLines } from '../../render/media.js';

export default class AssetShow extends AssetCommand {
  static summary = 'One item of the media catalog: its texts, former names and versions';

  static examples = ['<%= config.bin %> asset show signs/left-arm'];

  static args = { name: Args.string({ description: "the item's name, a former name, or ~<id>", required: true }) };

  static flags = { ...AssetCommand.targetFlags };

  async run(): Promise<unknown> {
    const { args, flags } = await this.parse(AssetShow);
    const { core, site } = await this.catalog(flags);
    const { readOnce } = await import('../../media/requests.js');
    const item = await readOnce(() => core.media.get({ site, item: args.name }));
    for (const line of itemLines(item)) this.log(line);
    return { ...item, reference: referenceOf(item) };
  }
}

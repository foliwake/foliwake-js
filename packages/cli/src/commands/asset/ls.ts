import { Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import type { Catalog } from '../../media/add-item.js';
import type { Filters, ItemRows } from '../../media/all-items.js';
import { ITEM_KINDS } from '../../media/item-kinds.js';
import { itemRowLines } from '../../render/media.js';

const NO_MATCH = 'No matching items.';

export default class AssetLs extends AssetCommand {
  static summary = "The items of the site's media catalog: pictures, recordings, videos, data files and downloads";

  static description =
    'Look here before you add a file that may be there already. --query finds a text in a name, title, alt text ' +
    'or tag, whatever its case. Items in the trash are listed only by --trash.';

  static examples = [
    '<%= config.bin %> asset ls --folder signs',
    '<%= config.bin %> asset ls --query "left turn" --json',
    '<%= config.bin %> asset ls --type file',
    '<%= config.bin %> asset ls --trash',
  ];

  static flags = {
    ...AssetCommand.targetFlags,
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
    query: Flags.string({ description: 'only items with this text in their name, title, alt text or tags' }),
    trash: Flags.boolean({ description: 'the items in the trash instead, the last one put there first' }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(AssetLs);
    const catalog = await this.catalog(flags);
    const { itemsOfKind } = await import('../../media/all-items.js');
    const { folder, query, tag: tags } = flags;
    const filters = { folder, query, tags, kind: flags.type };
    const { items } = flags.trash ? await this.trash(catalog, filters) : await itemsOfKind(catalog, filters);
    for (const line of itemRowLines(items)) this.log(line);
    const isWhole = Object.values(filters).every((value) => value === undefined);
    if (items.length === 0) this.log(isWhole ? (flags.trash ? 'The trash is empty.' : 'No items.') : NO_MATCH);
    return { items };
  }

  /** The last item put in the trash first. */
  private async trash(catalog: Catalog, filters: Filters): Promise<ItemRows> {
    const { itemsOfKind } = await import('../../media/all-items.js');
    const { askTrash } = await import('../../media/trash.js');
    return askTrash(catalog, () => itemsOfKind(catalog, { ...filters, trashed: true, order: 'newest' }));
  }
}

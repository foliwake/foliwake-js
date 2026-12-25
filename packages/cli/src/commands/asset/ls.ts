import { Flags } from '@oclif/core';

import { AssetCommand } from '../../asset-command.js';
import { itemRowLines } from '../../render/media.js';

const PAGE = 200;

export default class AssetLs extends AssetCommand {
  static summary = "The pictures in the site's media catalog";

  static description =
    'Look here before you add a picture that may be there already. --query finds a text in a name, title, alt text ' +
    'or tag, whatever its case.';

  static examples = [
    '<%= config.bin %> asset ls --folder signs',
    '<%= config.bin %> asset ls --query "left turn" --json',
  ];

  static flags = {
    ...AssetCommand.targetFlags,
    folder: Flags.string({ description: 'only items below this folder, subfolders included' }),
    type: Flags.string({ description: 'only items of this kind', options: ['image'] }),
    tag: Flags.string({
      description: 'only items with this tag (several: with all of them)',
      multiple: true,
      multipleNonGreedy: true,
    }),
    query: Flags.string({ description: 'only items with this text in their name, title, alt text or tags' }),
  };

  async run(): Promise<unknown> {
    const { flags } = await this.parse(AssetLs);
    const { core, site } = await this.catalog(flags);
    const { folder, query, tag: tags } = flags;
    const asked = { site, folder, query, tags, kind: flags.type as 'image' | undefined, limit: PAGE };
    const items = [];
    let cursor: string | undefined;
    do {
      const page = await core.media.list({ ...asked, cursor });
      items.push(...page.items);
      cursor = page.cursor ?? undefined;
    } while (cursor !== undefined);
    for (const line of itemRowLines(items)) this.log(line);
    if (items.length === 0) this.log('No items.');
    return { items };
  }
}

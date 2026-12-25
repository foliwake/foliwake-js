import { Flags } from '@oclif/core';

import type { CoreOutput } from '@foliwake/core-contract';

import { AssetCommand } from '../../asset-command.js';
import { itemRowLines } from '../../render/media.js';

const PAGE = 200;

type Page = CoreOutput<'media.list'>;

/** Every page of the list. A cursor the server does not take, as after its update, starts the list again, once. */
async function allPages(ask: (cursor: string | undefined) => Promise<Page>): Promise<Page['items']> {
  const { codeOf, readOnce } = await import('../../media/requests.js');
  let mayRestart = true;
  let items: Page['items'] = [];
  let cursor: string | undefined;
  for (;;) {
    try {
      const page = await readOnce(() => ask(cursor));
      items.push(...page.items);
      if (page.cursor === null) return items;
      cursor = page.cursor;
    } catch (error) {
      if (cursor === undefined || !mayRestart || codeOf(error) !== 'CURSOR_INVALID') throw error;
      mayRestart = false;
      items = [];
      cursor = undefined;
    }
  }
}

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
    const items = await allPages((cursor) => core.media.list({ ...asked, cursor }));
    for (const line of itemRowLines(items)) this.log(line);
    if (items.length === 0) this.log('No items.');
    return { items };
  }
}

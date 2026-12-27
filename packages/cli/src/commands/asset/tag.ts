import { Args, Flags } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import type { Catalog, MediaItem } from '../../media/add-picture.js';

/** How often the tags are worked out again when somebody else changed the item meanwhile. */
const TRIES = 5;

interface TagChange {
  add: readonly string[];
  remove: readonly string[];
}

/** The item's own tags stay as they are, one that is there twice too. */
const tagsAfter = ({ tags }: MediaItem, { add, remove }: TagChange): string[] =>
  [...tags, ...new Set(add.filter((tag) => !tags.includes(tag)))].filter((tag) => !remove.includes(tag)).sort();

/** Adds and removes the tags on the item as it is, also when it changes while this runs. */
async function retag(catalog: Catalog, name: string, change: TagChange): Promise<MediaItem> {
  const { core, site } = catalog;
  const { changeOnce, isOutdated, readOnce } = await import('../../media/requests.js');
  for (let tried = 1; ; tried += 1) {
    const item = await readOnce(() => core.media.get({ site, item: name }));
    const tags = tagsAfter(item, change);
    if (tags.join('\n') === item.tags.join('\n')) return item;
    try {
      const edit = (request: string) => core.media.edit({ site, request, item: `~${item.id}`, rev: item.rev, tags });
      return (await changeOnce(catalog, edit)).item;
    } catch (error) {
      if (!isOutdated(error) || tried >= TRIES) throw error;
    }
  }
}

export default class AssetTag extends AssetCommand {
  static summary = 'Add tags to an item of the media catalog, or remove them';

  static examples = [
    '<%= config.bin %> asset tag signs/left-arm maneuvers signals',
    '<%= config.bin %> asset tag signs/left-arm --remove draft',
  ];

  static strict = false;

  static args = { name: Args.string({ description: "the item's name, a former name, or ~<id>", required: true }) };

  static flags = {
    ...AssetCommand.targetFlags,
    remove: Flags.string({
      description: 'a tag to remove (may be given several times)',
      multiple: true,
      multipleNonGreedy: true,
    }),
  };

  async run(): Promise<unknown> {
    const { args, argv, flags } = await this.parse(AssetTag);
    const add = (argv as string[]).slice(1).map((tag) => tag.trim());
    const change = { add, remove: flags.remove ?? [] };
    if (add.length + change.remove.length === 0) {
      throw new UsageError('Name the tags to add after the item, or the ones to remove with --remove.');
    }
    const item = await retag(await this.catalog(flags), args.name, change);
    this.log(`${item.path}: ${item.tags.length > 0 ? item.tags.join(', ') : 'no tags'}`);
    return item;
  }
}

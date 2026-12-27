import { Args } from '@oclif/core';

import { AssetCommand, UsageError } from '../../asset-command.js';
import { problemOf } from '../../asset-report.js';
import { NEEDS_ENGINE, localFlag } from '../../core-flags.js';
import { localRuntime } from '../../local-runtime.js';
import type { Catalog, MediaItem } from '../../media/add-picture.js';
import type { PictureUsage, SiteUses } from '../../media/usage.js';
import { usageLines } from '../../render/usage.js';

const SCHEME = /^asset:/;

export default class AssetUsage extends AssetCommand {
  static summary = 'Which pages use a picture of the media catalog: live, in the preview and in the working files here';

  static description =
    'Look here before you change a picture: another version of it changes every page that uses it. The server names ' +
    'the pages of the live site and the preview. In a project folder, with the Foliwake engine on this computer, the ' +
    'working files are read too, with file and line, also where they use a former name or ~<id>. What could not be ' +
    'looked at is said. Exits 1 when the catalog has no such name, the server gave no answer or the project here ' +
    'could not be read.';

  static examples = [
    '<%= config.bin %> asset usage signs/left-arm',
    '<%= config.bin %> asset usage signs/left-arm --json',
  ];

  static args = { name: Args.string({ description: "the item's name, a former name, or ~<id>", required: true }) };

  static flags = {
    ...AssetCommand.targetFlags,
    config: localFlag(
      'config',
      'project configuration of the working files (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json)',
      'a local project configuration',
    ),
    content: localFlag(
      'content',
      "read the working files of this folder instead of the project's content sources",
      'a folder of working files',
    ),
  };

  async run(): Promise<PictureUsage> {
    const { args, flags } = await this.parse(AssetUsage);
    for (const name of ['config', 'content'] as const) {
      if (flags[name] !== undefined && localRuntime() === null) throw new UsageError(`--${name} ${NEEDS_ENGINE}`);
    }
    const { workingNames } = await import('../../media/working-uses.js');
    const { usageOf } = await import('../../media/usage.js');
    const name = args.name.replace(SCHEME, '');
    const { catalog, item, site } = await this.askSite(flags, name);
    const asked = catalog && { origin: catalog.files.origin, site: catalog.site };
    const names = await workingNames(asked, flags);
    const usage = usageOf(name, item, site, names);
    const where = catalog === null ? 'the site' : `site ${catalog.site}`;
    for (const line of usageLines(usage, where)) this.log(line);
    const hasFailed = names.state === 'unread' && names.reason === 'failed';
    if (site.state !== 'told' || hasFailed) process.exitCode = 1;
    return usage;
  }

  /** What the server says of the name; a failure is part of the answer: the working files are read all the same. */
  private async askSite(flags: { server?: string; site?: string }, name: string) {
    const { findItem } = await import('../../media/add-picture.js');
    const { askUses } = await import('../../media/usage.js');
    let catalog: Catalog | null = null;
    let item: MediaItem | null = null;
    let site: SiteUses;
    try {
      catalog = await this.catalog(flags);
      item = await findItem(catalog, name);
      site = item === null ? { state: 'unknown-name' } : await askUses(catalog, item);
    } catch (error) {
      const { problem, code } = problemOf(await this.sayFailure(error, undefined), error);
      site = { state: 'untold', problem, ...(code === undefined ? {} : { code }) };
    }
    return { catalog, item, site };
  }
}

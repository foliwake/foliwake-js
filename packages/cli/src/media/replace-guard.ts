// What stands between `--update` and a picture that several pages show: they are named, and it is replaced only when a
// person says so, or the command line did. Not knowing where a picture stands counts as several pages, never as one.
import { failureLines } from '../asset-refusal.js';
import { notReadLines, usageCount, usedLines } from '../render/usage.js';
import type { Catalog, MediaItem } from './add-item.js';
import { nounOf } from './item-kinds.js';
import { codeOf } from './requests.js';
import { type PictureUsage, type SiteUses, type UsingPage, askUses, shownIn, usageOf } from './usage.js';
import { type WorkingNames, workingNames } from './working-uses.js';

export const ALL_PAGES = '--all-pages';

/** The picture stays as it is; `usage`: which pages show it. */
export class NotReplaced extends Error {
  constructor(
    message: string,
    readonly code: 'PICTURE_SHARED' | 'PICTURE_USE_UNKNOWN',
    readonly usage: PictureUsage,
  ) {
    super(message);
  }
}

interface GuardOptions {
  /** The command line allows it already. */
  allPages: boolean;
  /** Asks a person; null: there is nobody to ask. */
  confirm: ((message: string) => Promise<boolean>) | null;
  say: (line: string) => void;
}

/** Whether the page is a header or footer in a channel that shows the picture. */
const isSharedPart = (page: UsingPage): boolean => shownIn(page).some(({ shared }) => shared !== null);

/** Whether replacing the picture changes more than one page; a header or footer is on many. */
export function isShared({ pages, site }: PictureUsage): boolean {
  return pages > 1 || (site.state === 'told' && site.pages.some(isSharedPart));
}

const ONE_ONLY =
  'To change one page only, add the file under a new name (--as <new name>) and use that name on the page.';

export class ReplaceGuard {
  /** Read once for all pictures of a command. */
  private names: Promise<WorkingNames> | null = null;

  constructor(private readonly options: GuardOptions) {}

  /** Returns when `item` may get another file; throws NotReplaced otherwise. */
  async check(catalog: Catalog, item: MediaItem): Promise<void> {
    const usage = await this.usageOf(catalog, item);
    const isUnknown = usage.site.state !== 'told';
    if (!isUnknown && !isShared(usage)) return;
    const { path, kind } = item;
    const noun = nounOf(kind);
    const what = isUnknown ? `It is not known which pages show ${path}` : `${path} is ${usageCount(usage)}`;
    this.options.say(`${what}${isUnknown ? `: ${problemIn(usage.site)}` : ':'}`);
    for (const line of usedLines(usage)) this.options.say(line);
    if (this.options.allPages || (await this.isConfirmed(noun))) return;
    const code = isUnknown ? 'PICTURE_USE_UNKNOWN' : 'PICTURE_SHARED';
    const effect = `all of them would show the new ${noun}`;
    const why = isUnknown ? `${what}, so it is not replaced` : `${what}, and ${effect}`;
    throw new NotReplaced(`${why}. Add ${ALL_PAGES} to replace it all the same. ${ONE_ONLY}`, code, usage);
  }

  private async isConfirmed(noun: string): Promise<boolean> {
    return (await this.options.confirm?.(`Replace the ${noun} on every page that shows it?`)) ?? false;
  }

  private async usageOf(catalog: Catalog, item: MediaItem): Promise<PictureUsage> {
    const names = await (this.names ??= this.readNames(catalog));
    return usageOf(item.path, item, await sitePages(catalog, item), names);
  }

  private async readNames({ files, site }: Catalog): Promise<WorkingNames> {
    const asked = { origin: files.origin, site };
    const names = await workingNames(asked, { config: undefined, content: undefined });
    for (const line of notReadLines(names)) this.options.say(line);
    return names;
  }
}

const problemIn = (site: SiteUses): string => (site.state === 'untold' ? site.problem : '');

async function sitePages(catalog: Catalog, item: MediaItem): Promise<SiteUses> {
  try {
    return await askUses(catalog, item);
  } catch (error) {
    const [problem = ''] = await failureLines(catalog.files, error);
    const code = codeOf(error);
    return { state: 'untold', problem, ...(code === null ? {} : { code }) };
  }
}

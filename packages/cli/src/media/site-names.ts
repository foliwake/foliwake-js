// What the names of a list find in the media catalog of a site, for the commands that look at many before they send
// anything.
import type { CoreOutput } from '@foliwake/core-contract';

import type { Catalog, MediaItem } from './add-item.js';
import { firstRequest } from './ask-versions.js';
import { type ItemFormat, isSameFile } from './item-kinds.js';
import { readPatiently } from './requests.js';
import { restoreCommand } from './restore-command.js';

type Resolved = CoreOutput<'media.resolve'>;
export type SiteItem = NonNullable<Resolved['names'][number]['item']>;

/** The items by the name that was asked for, which may be a former one; a name that finds nothing is not there. */
export type SiteNames = ReadonlyMap<string, SiteItem>;

export interface SiteAnswer {
  names: SiteNames;
  /** The largest picture the site takes. */
  maxBytes: number;
}

export async function askNames({ core, site }: Catalog, names: readonly string[]): Promise<SiteAnswer> {
  const found = new Map<string, SiteItem>();
  let maxBytes = 0;
  for (let at = 0; at < names.length;) {
    const some = firstRequest(names.slice(at));
    const answer = await readPatiently(() => core.media.resolve({ site, names: some }));
    for (const { name, item } of answer.names) if (item !== null) found.set(name, item);
    maxBytes = answer.maxBytes;
    at += some.length;
  }
  return { names: found, maxBytes };
}

export const showsPicture = (picture: { sha256: string } & ItemFormat, { current }: SiteItem): boolean =>
  isSameFile(current, picture);

export const trashedName = ({ files }: Catalog, { path }: { path: string }): string =>
  `the name belongs to ${path}, which is in the trash of the site: \`${restoreCommand(path, files)}\` takes it out`;

/** The words of a picture in a list; undefined: the list says nothing of it. */
export interface ListedWords {
  title?: string | undefined;
  alt?: MediaItem['alt'] | undefined;
  tags?: readonly string[] | undefined;
}

const altForm = (alt: MediaItem['alt']): string =>
  JSON.stringify(alt === null || typeof alt === 'string' ? alt : Object.entries(alt).sort());

const tagsForm = (tags: readonly string[]): string => JSON.stringify([...tags].sort());

/** Which words of a list the item of the site has others of. */
export function otherWords(
  { title, alt, tags }: ListedWords,
  there: Pick<SiteItem, 'title' | 'alt' | 'tags'>,
): string[] {
  return [
    ...(title === undefined || title === there.title ? [] : ['title']),
    ...(alt === undefined || altForm(alt) === altForm(there.alt) ? [] : ['alt text']),
    ...(tags === undefined || tagsForm(tags) === tagsForm(there.tags) ? [] : ['tags']),
  ];
}

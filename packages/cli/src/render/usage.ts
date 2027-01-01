// The text about where a picture of the media catalog is used: `foliwake asset usage`, and what is said before a
// picture that several pages show is replaced.
import { type PictureUsage, type ShownIn, type UsingPage, newUses, shownIn } from '../media/usage.js';
import type { NamedPictures } from '../local-runtime.js';
import type { Unlooked, Unproven, WorkingNames, WorkingUse, WorkingUses } from '../media/working-uses.js';

export const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** `used on 3 pages`; `at least` when something was not looked at. */
export const usageCount = ({ pages, complete }: PictureUsage): string =>
  `used on ${complete ? '' : 'at least '}${count(pages, 'page')}`;

/** What the picture is called now, else what it was asked for as. */
const nameOf = ({ item, name }: PictureUsage): string => item?.path ?? name;

const versionsIn = ({ channel, versions }: ShownIn): string => `${channel} v${versions.join(', v')}`;

/** `title` is that of the preview when it has the page, so a place that is only live is told by its path. */
function placeLine({ path, shared }: ShownIn, title: string | null, where: readonly ShownIn[]): string {
  const own = where.some(({ channel }) => channel === 'preview') ? title : null;
  const name = shared === null ? (own ?? '') : `the site's ${shared}, which other pages show`;
  return `${path}${name === '' ? '' : `  ${name}`}  (${where.map(versionsIn).join('; ')})`;
}

/** A page as each channel has it that shows the picture; once when it is the same in both. */
function pageLine(page: UsingPage): string {
  const places = shownIn(page);
  const [first, second] = places;
  const isOne = second === undefined || (first?.path === second.path && first.shared === second.shared);
  if (first !== undefined && isOne) return `  ${placeLine(first, page.title, places)}`;
  return `  ${places.map((place) => placeLine(place, page.title, [place])).join('; ')}`;
}

/** A place in a working file; another name than the present one is shown, and that the file may be of another site. */
function placeOf({ file, line, page, as }: WorkingUse, usage: PictureUsage): string {
  const at = page.path ?? page.id;
  const name = as === nameOf(usage) ? '' : `, as asset:${as}`;
  const { working } = usage;
  const mark = working.state === 'read' && working.unproven !== null ? `  (${NOT_PROVEN})` : '';
  return `  ${file}:${line}${at === null ? '' : `  ${at}`}${name}${mark}`;
}

/** So many pages are named where they are not what was asked for. */
const NAMED_MAX = 10;

/** The first lines, and how many there are beside them. */
export function firstOf(lines: readonly string[], max = NAMED_MAX, indent = '  '): string[] {
  const left = lines.length - max;
  return left <= 0 ? [...lines] : [...lines.slice(0, max), `${indent}and ${left} more`];
}

/** The pages of the site, then the files here whose pages are not among them. */
export function usedLines(usage: PictureUsage): string[] {
  const { site } = usage;
  const pages = site.state === 'told' ? site.pages.map(pageLine) : [];
  const files = newUses(usage).map((use) => placeOf(use, usage));
  return firstOf([...pages, ...files]);
}

export const unreadLine = ({ file, line, why }: { file: string; line: number | null; why: string }): string =>
  `  ${file}${line === null ? '' : `:${line}`}  ${why}`;

/** The sources whose pages are not files here. */
export function elsewhereLines(elsewhere: NamedPictures['elsewhere']): string[] {
  const others = elsewhere.map(({ source, plugin }) => `${source} (${plugin})`).join(', ');
  return elsewhere.length === 0 ? [] : [`Not looked at, since its pages are not files here: source ${others}.`];
}

/** Why no working file was read. */
export const notLookedLine = ({ why }: Pick<Unlooked, 'why'>): string =>
  `Working files were not looked at: ${why.replace(/\.$/, '')}.`;

export const NOT_PROVEN = 'not proven to be of this site';

/** Why the working files that were read prove nothing about the site; nothing when they are of it. */
export function unprovenLines(unproven: Unproven | null): string[] {
  if (unproven === null) return [];
  const why = unproven.why.replace(/\.$/, '');
  return [`The working files here are ${NOT_PROVEN}: ${why}. The site may have others, which were not looked at.`];
}

/** What of the working files was not read, or proves nothing; no line when all is well. */
export function notReadLines(working: WorkingNames | WorkingUses): string[] {
  if (working.state === 'unread') return [notLookedLine(working)];
  const { unread, elsewhere } = 'found' in working ? working.found : working;
  return [
    ...unprovenLines(working.unproven),
    ...elsewhereLines(elsewhere),
    ...(unread.length === 0 ? [] : ['Could not be read, and may use the picture too:', ...unread.map(unreadLine)]),
  ];
}

function summary(usage: PictureUsage): string {
  const { pages, complete } = usage;
  const picture = `asset:${nameOf(usage)}`;
  if (pages > 0) return `${picture} is ${usageCount(usage)}.`;
  if (complete) return `No page uses ${picture}.`;
  return `No page that uses ${picture} was found, but not everything was looked at.`;
}

function siteLines({ site, name, item }: PictureUsage, where: string): string[] {
  if (site.state === 'unknown-name') return [`The media catalog of ${where} has nothing named ${name}.`];
  if (site.state === 'untold') {
    const names = 'Its other names are not known either, so the working files were searched for this one only.';
    return [`The pages of the site are not known: ${site.problem}`, ...(item === null ? [names] : [])];
  }
  const missing = [
    ...(site.live === null ? ['The site has no live release yet.'] : []),
    ...(site.preview === null ? ['The site has no preview yet.'] : []),
  ];
  if (site.total === 0) return [`No page of ${where} shows it, live or in the preview.`, ...missing];
  const counts = `live ${count(site.live?.pages ?? 0, 'page')}, preview ${count(site.preview?.pages ?? 0, 'page')}`;
  const left = site.total - site.pages.length;
  const more = left > 0 ? [`  and ${left} more, which the server does not name`] : [];
  return [`On ${where}: ${counts}`, ...site.pages.map(pageLine), ...more, ...missing];
}

function workingLines(usage: PictureUsage): string[] {
  const { working } = usage;
  if (working.state === 'unread') return notReadLines(working);
  const { looked, uses } = working;
  const read = `${count(looked, 'page')} read`;
  const found = uses.map((use) => placeOf(use, usage));
  const head = found.length === 0 ? `No working file here names it (${read}).` : `In the working files here (${read}):`;
  return [head, ...found, ...notReadLines(working)];
}

/** The whole answer; `where`: how the site is called. */
export function usageLines(usage: PictureUsage, where: string): string[] {
  const aliases = usage.item?.aliases ?? [];
  const former = aliases.length === 0 ? [] : [`Former names, which count too: ${aliases.join(', ')}`];
  const trash = usage.item?.state === 'trashed' ? ['It is in the trash: no page can newly show it.'] : [];
  return [summary(usage), ...trash, ...former, '', ...siteLines(usage, where), '', ...workingLines(usage)];
}

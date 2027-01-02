// What the media catalog calls a picture when nobody says: its path below the content folder, without the extension, in
// the letters the catalog takes. Two files can fold to one name; the callers refuse that, and never add a suffix.
import path from 'node:path';

/** The picture formats the catalog takes, by extension: what the server stores each as. */
const FORMATS: Readonly<Record<string, string>> = {
  '.jpg': 'jpg',
  '.jpeg': 'jpg',
  '.png': 'png',
  '.webp': 'webp',
  '.gif': 'gif',
  '.avif': 'avif',
  '.svg': 'svg',
};

/** The format of a picture file, by its name; null for any other file. */
export const pictureFormatOf = (file: string): string | null => FORMATS[path.extname(file).toLowerCase()] ?? null;

const ACCENTS = /\p{M}/gu;

/** One folder or file name in the letters of an item path; empty when none of its own is left. */
function foldedSegment(segment: string): string {
  const plain = segment.normalize('NFKD').replace(ACCENTS, '').toLowerCase();
  return plain
    .replace(/[^a-z0-9_]+/g, '-')
    .replace(/^[-_]+/, '')
    .replace(/-+$/, '');
}

/**
 * The item path of a file, from its path below the content folder: `Signs/Left arm (final).png` →
 * `signs/left-arm-final`. Null when a part of it has no letter of a-z and no digit.
 */
export function itemPathOf(relative: string): string | null {
  const { dir, name } = path.posix.parse(relative.split(path.sep).join('/'));
  const segments = [...dir.split('/').filter((segment) => segment !== ''), name].map(foldedSegment);
  return segments.includes('') ? null : segments.join('/');
}

const ITEM_ID = /^as_[0-9a-hjkmnp-tv-z]{20}$/;

/** Whether `id` can be the id of an item of a site (the engine's src/catalog/rules/values.ts `isItemIdOf`). */
export const isItemId = (id: string): boolean => ITEM_ID.test(id);

const SEGMENT = /^[a-z0-9][a-z0-9_-]*$/;
const PATH_MAX = 200;
const SEGMENTS_MAX = 10;

/** Whether the catalog takes `name` as an item path as it is (the engine's src/catalog/rules/values.ts `isPath`). */
export function isItemPath(name: string): boolean {
  const segments = name.split('/');
  return name.length <= PATH_MAX && segments.length <= SEGMENTS_MAX && segments.every((each) => SEGMENT.test(each));
}

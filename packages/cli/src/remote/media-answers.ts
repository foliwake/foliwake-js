// What a server says of files of the media catalog, checked as its answer comes in and before anything uses it. The
// SHA-256 of a version, its extensions and the name of an item become names of files here and on the way to the
// server; with a `..` or a slash in one of them, a command could read, write or remove a file anywhere else.
import { type Check, type Fields, isExtension, isObject, isSha256, isText } from '../media/field-checks.js';
import { isItemPath } from '../media/names.js';

const isName: Check = (value) => isText(value) && isItemPath(value as string);
const isExtensionOrNone: Check = (value) => value === null || isExtension(value);

const FILE: Readonly<Record<string, Check>> = {
  sha256: isSha256,
  ext: isExtension,
  original: isExtensionOrNone, // not said by an older server
};
const ITEM: Readonly<Record<string, Check>> = { path: isName };

/** A file has a SHA-256; an item has a current version, in contrast to a page, whose path is an address. */
function checksOf(value: Fields): Readonly<Record<string, Check>> {
  return { ...('sha256' in value ? FILE : {}), ...('current' in value ? ITEM : {}) };
}

/** The first field, at any depth, that says of a file or an item what no such thing can have; null without one. */
export function wrongMediaField(answer: unknown): string | null {
  if (typeof answer !== 'object' || answer === null) return null;
  const checks = isObject(answer) ? checksOf(answer) : {};
  const fields = answer as Fields;
  const wrong = Object.keys(checks).find((name) => fields[name] !== undefined && !checks[name]!(fields[name]));
  if (wrong !== undefined) return wrong;
  for (const value of Object.values(answer)) {
    const inside = wrongMediaField(value);
    if (inside !== null) return inside;
  }
  return null;
}

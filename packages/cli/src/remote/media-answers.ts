// What a server says of files of the media catalog, checked as its answer comes in and before anything uses it. The
// SHA-256 of a version, its extensions and the name of an item become names of files here and on the way to the
// server; with a `..` or a slash in one of them, a command could read, write or remove a file anywhere else. Looked at
// is where the contract has items and their versions, and nothing else: the alt text of an item may be a map with any
// keys, and the path of a page is an address.
import type { ProcedureName } from '@foliwake/core-contract';

import { type Check, type Fields, isExtension, isObject, isSha256, isText } from '../media/field-checks.js';
import { isItemPath } from '../media/names.js';

type MediaProcedure = Extract<ProcedureName, `media.${string}`>;

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const itemIn = (value: unknown): unknown => (isObject(value) ? value.item : null);

/** A compact row, whose version is told without its file. */
const nameAlone = (value: unknown): unknown => (isObject(value) ? { path: value.path } : null);

const noItems = (): unknown[] => [];
/** The item that a change left. */
const changed = (answer: Fields): unknown[] => [answer.item];

/** Where the answer of each procedure has items; a new procedure of the contract does not build without its line. */
const ITEMS: Readonly<Record<MediaProcedure, (answer: Fields) => unknown[]>> = {
  'media.addVersion': changed,
  'media.create': changed,
  'media.createPlan': ({ files }) => listOf(files).map(itemIn),
  'media.edit': changed,
  'media.get': (answer) => [answer],
  'media.list': ({ items }) => listOf(items),
  'media.move': changed,
  'media.request': noItems,
  'media.resolve': ({ names }) => listOf(names).map(itemIn),
  'media.restore': changed,
  'media.tags': noItems,
  'media.trash': changed,
  'media.tree': noItems,
  'media.unused': ({ items }) => listOf(items).map(nameAlone),
  'media.uses': noItems,
};

const isMedia = (procedure: string): procedure is MediaProcedure => Object.hasOwn(ITEMS, procedure);

const isName: Check = (value) => isText(value) && isItemPath(value as string);
/** An older server does not say the original extension. */
const isExtensionOrNone: Check = (value) => value === undefined || value === null || isExtension(value);

const VERSION: Readonly<Record<string, Check>> = { sha256: isSha256, ext: isExtension, original: isExtensionOrNone };

const wrongIn = (value: Fields, checks: Readonly<Record<string, Check>>): string | undefined =>
  Object.keys(checks).find((name) => !checks[name]!(value[name]));

/** The versions of an item: a list, and the current one, which some answers have as a number of that list. */
const versionsOf = ({ current, versions }: Fields): Fields[] => [current, ...listOf(versions)].filter(isObject);

function wrongItemField(item: Fields): string | undefined {
  const wrong = versionsOf(item).map((version) => wrongIn(version, VERSION));
  return wrongIn(item, { path: isName }) ?? wrong.find((field) => field !== undefined);
}

/** The first field of an item or a version in the answer that no such thing can have; null without one. */
export function wrongMediaField(procedure: string, answer: unknown): string | null {
  if (!isMedia(procedure) || !isObject(answer)) return null;
  const wrong = ITEMS[procedure](answer).filter(isObject).map(wrongItemField);
  return wrong.find((field) => field !== undefined) ?? null;
}

// What is known against files before the first of them is sent, for the commands that take many: what this computer
// sees of each, its name, whether it can be read and the check of its format; then what the server says of them
// together. The command decides what follows: `asset add` sends nothing, `push --images` goes on with the others.
import { endsCommand } from '../files/file-end.js';
import { HeldFile } from '../files/held-file.js';
import { isCheckedHere, refusalOf } from '../files/local-check.js';
import { type Catalog, ItemError, type ItemSource } from './add-item.js';
import { askCreatePlan } from './create-plan.js';
import { type ItemFormat, laterFormatOf } from './item-kinds.js';
import { isItemPath } from './names.js';
import { olderThanFormat } from './refused-format.js';
import { askNames } from './site-names.js';

/** A file, and the name it is to get in the catalog; null: it gets none. */
export interface NamedSource extends ItemSource {
  name: string | null;
}

export interface FileProblem {
  file: string;
  error: Error;
}

/** Why the file cannot be sent, as far as it is known here; null: nothing is. One that cannot be read throws. */
export async function problemOfFile(held: HeldFile, file: string, { ext }: Pick<ItemFormat, 'ext'>) {
  if (held.size === 0) return new ItemError(`${file} is empty.`);
  if (isCheckedHere(ext)) return refusalOf({ held, ext });
  await held.read(0, 1);
  return null;
}

const NAME_RULE = 'a name has at most 200 characters and 10 parts. Name the file with --as <name>.';

async function problemHere({ file, source = file, format, name }: NamedSource): Promise<Error | null> {
  if (name !== null && !isItemPath(name)) return new ItemError(`${file} cannot be "${name}": ${NAME_RULE}`);
  try {
    return await problemOfFile(await HeldFile.at(source, file), file, format);
  } catch (error) {
    if (endsCommand(error)) throw error;
    return error as Error;
  }
}

/** Every file that cannot be sent, as far as this computer knows; the server is not asked. */
export async function problemsHere(files: readonly NamedSource[]): Promise<FileProblem[]> {
  const problems: FileProblem[] = [];
  for (const each of files) {
    const error = await problemHere(each);
    if (error !== null) problems.push({ file: each.file, error });
  }
  return problems;
}

/**
 * The files whose names lead to one item, since one of them is a former name of it: each would become a version of
 * that item, and again with every run.
 */
export async function filesOfOneItem(catalog: Catalog, files: readonly NamedSource[]): Promise<FileProblem[]> {
  const named = files.flatMap(({ file, name }) => (name === null ? [] : [{ file, name }]));
  if (named.length < 2) return [];
  const { names } = await askNames(
    catalog,
    named.map(({ name }) => name),
  );
  const byItem = new Map<string, { file: string; name: string }[]>();
  for (const each of named) {
    const id = names.get(each.name)?.id;
    if (id !== undefined) byItem.set(id, [...(byItem.get(id) ?? []), each]);
  }
  return [...byItem.values()].filter(({ length }) => length > 1).flatMap((same) => same.map(problemOfShared(same)));
}

const problemOfShared = (same: readonly { name: string }[]) => {
  const all = same.map(({ name }) => `"${name}"`).join(' and ');
  return ({ file }: { file: string }): FileProblem => {
    return { file, error: new ItemError(`${file}: ${all} are names of one item. Add one of these files, by itself.`) };
  };
};

export interface UnknownFormat {
  format: ItemFormat;
  /** What to do, with the server's name. */
  why: string;
}

/**
 * The format among `files` that the server is too old for, asked with the first file of it, so that it is told once and
 * not of each file; null: the server knows them all. The files have passed `problemsHere`.
 */
export async function unknownFormatOf(catalog: Catalog, files: readonly NamedSource[]): Promise<UnknownFormat | null> {
  const first = files.find(({ name, format }) => name !== null && laterFormatOf(format) !== null);
  if (first === undefined) return null;
  const { file, source = file, format, name } = first;
  const { sha256, size: bytes } = await (await HeldFile.at(source, file)).digest();
  const [planned] = await askCreatePlan(catalog, [{ name: name!, sha256, bytes, ...format }]);
  const why = olderThanFormat(catalog.files.origin, format, planned?.problem?.code ?? null);
  return why === null ? null : { format, why };
}

// What is known against files before the first of them is sent, for the commands that take many: the check that this
// computer makes of each (files/local-check.ts), and one question for the formats that an older server does not know.
import type { FilesApiError } from '../files/files-http.js';
import { HeldFile } from '../files/held-file.js';
import { refusalOf } from '../files/local-check.js';
import type { Catalog, ItemSource } from './add-item.js';
import { askCreatePlan } from './create-plan.js';
import { type ItemFormat, laterFormatOf } from './item-kinds.js';
import { isItemPath } from './names.js';
import { olderThanFormat } from './refused-format.js';

/** A file, and the name it is to get in the catalog; null: it gets none. */
export interface NamedSource extends ItemSource {
  name: string | null;
}

export interface RefusedFile {
  file: string;
  refusal: FilesApiError;
}

/** The refusal of a file; one that cannot be read is left to its turn, which says why. */
async function refusalIn({ file, source = file, format }: ItemSource): Promise<FilesApiError | null> {
  const held = await HeldFile.at(source, file).catch(() => null);
  return held === null ? null : refusalOf({ held, ext: format.ext });
}

/** Every file that the server would refuse, as far as it is known here. */
export async function refusedHere(files: readonly ItemSource[]): Promise<RefusedFile[]> {
  const refused: RefusedFile[] = [];
  for (const each of files) {
    const refusal = await refusalIn(each);
    if (refusal !== null) refused.push({ file: each.file, refusal });
  }
  return refused;
}

export interface UnknownFormat {
  format: ItemFormat;
  /** What to do, with the server's name. */
  why: string;
}

/**
 * The format among `files` that the server is too old for, asked with the first file of it, so that it is told once and
 * not of each file; null: the server knows them all.
 */
export async function unknownFormatOf(catalog: Catalog, files: readonly NamedSource[]): Promise<UnknownFormat | null> {
  const isAsked = ({ name, format }: NamedSource) =>
    laterFormatOf(format) !== null && name !== null && isItemPath(name);
  const first = files.find(isAsked);
  if (first === undefined) return null;
  const { file, source = file, format, name } = first;
  const { sha256, size: bytes } = await (await HeldFile.at(source, file)).digest();
  const [planned] = await askCreatePlan(catalog, [{ name: name!, sha256, bytes, ...format }]);
  const why = olderThanFormat(catalog.files.origin, format, planned?.problem?.code ?? null);
  return why === null ? null : { format, why };
}

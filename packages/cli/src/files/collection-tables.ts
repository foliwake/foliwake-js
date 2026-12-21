// The tables a site's collections read (structured content): `collections/<name>.json` of the site code names a
// source and a path inside it (`from`). A table file (`.csv`, `.json`, `.jsonl`) is read whole by the engine and never
// served, so a push carries it inline: never as a pointer, never by upload. Ported from the engine's
// src/collections/site-code.ts (`collectionTablePaths`) and packages/tabular-core (`tableFormatOf`), foliwake/foliwake,
// which this package cannot import. Keep them in step.
//
// Only `from` is read here. Whether a collection is valid is the site check's and the engine's to say: a file that
// cannot be read names no table.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

/** The folder of the collection files in the site code. */
export const COLLECTIONS_FOLDER = 'collections';
/** The source a collection reads when its `from` names none: the site's primary source (tabular-core). */
export const PRIMARY_SOURCE = 'content';

/** The extensions of table files a collection may read (tabular-core `tableFormatOf`). */
const TABLE_FILE = /\.(csv|json|jsonl)$/i;

/** Whether a path is a table file by its extension. */
export const isTablePath = (file: string): boolean => TABLE_FILE.test(file);

/** Where one collection reads its rows. */
export interface CollectionInput {
  /** The collection file, such as `collections/events.json`. */
  file: string;
  /** The id of the content source it reads. */
  source: string;
  /** The path inside that source, or null when the file names none (a Sheet tab, or no valid `from`). */
  path: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** `from` of a collection file's text; null when the text is no collection the engine could read. */
export function collectionInputOf(file: string, text: string): CollectionInput | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isRecord(value.from)) return null;
  const { source = PRIMARY_SOURCE, path: inSource, tab } = value.from;
  if (typeof source !== 'string') return null;
  const isFile = typeof inSource === 'string' && tab === undefined;
  return { file, source, path: isFile ? inSource : null };
}

/** `collections/<name>.json`: one level, a JSON file, not hidden (the engine never reads a name starting with "."). */
const COLLECTION_FILE = /^collections\/[^/.][^/]*\.json$/;

/** Whether a code path is a collection file. */
export const isCollectionFile = (file: string): boolean => COLLECTION_FILE.test(file);

/** Every collection's input, from the collection files' texts by path. */
export function collectionInputs(texts: ReadonlyMap<string, string>): CollectionInput[] {
  const inputs = [...texts]
    .filter(([file]) => isCollectionFile(file))
    .map(([file, text]) => collectionInputOf(file, text));
  return inputs.filter((input): input is CollectionInput => input !== null).sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** The collection files of the project folder `root`, by code path; none without a collections/ folder. */
export async function folderCollectionTexts(root: string): Promise<Map<string, string>> {
  const folder = path.join(root, COLLECTIONS_FOLDER);
  const entries = await readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  });
  const texts = new Map<string, string>();
  for (const entry of entries.filter((each) => each.isFile())) {
    const file = `${COLLECTIONS_FOLDER}/${entry.name}`;
    if (isCollectionFile(file)) texts.set(file, await readFile(path.join(folder, entry.name), 'utf8'));
  }
  return new Map([...texts].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The table files the collections read from the source `sourceId`: folder-relative paths, each once, sorted. */
export function tablePathsOf(inputs: readonly CollectionInput[], sourceId: string): string[] {
  const paths = inputs
    .filter((input) => input.source === sourceId && input.path !== null && isTablePath(input.path))
    .map((input) => input.path as string);
  return [...new Set(paths)].sort();
}

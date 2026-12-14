// How a push from a project folder classifies a path (file-layer slice 4d), ported from the engine because this
// package cannot import it. Keep it in step with the engine (foliwake/foliwake):
//   - the data kinds and formats: src/files/kinds.ts, src/files/{geojson,audio,text}.ts and the media types of
//     packages/release-formats/src/data-files.ts;
//   - the reserved data paths: src/files/pointer.ts `isReservedDataPath`, src/files/companions.ts,
//     src/content/narration.ts `isNarrationSidecar`, src/files/prepared.ts;
//   - what `sources.push` takes: src/core/sources/push-schema.ts.
// Whether a site takes a kind is decided by the server (its `files` setting), never here.
import path from 'node:path';

/** One data file format: its canonical extension (with the dot), its aliases and the media type it is stored with. */
export interface DataFormat {
  readonly ext: string;
  readonly aliases: readonly string[];
  readonly contentType: string;
}

/** One data kind of the engine's registry (images are not data files). */
export interface DataKind {
  readonly id: 'geojson' | 'audio' | 'text';
  readonly formats: readonly DataFormat[];
}

const format = (ext: string, contentType: string): DataFormat => Object.freeze({ ext, aliases: [], contentType });

/** The engine's data kinds, in its lookup order (src/files/kinds.ts DATA_KINDS). */
export const DATA_KINDS: readonly DataKind[] = Object.freeze([
  { id: 'geojson', formats: [format('.geojson', 'application/geo+json')] },
  { id: 'audio', formats: [format('.mp3', 'audio/mpeg')] },
  {
    id: 'text',
    formats: [
      format('.csv', 'text/csv; charset=utf-8'),
      format('.json', 'application/json'),
      format('.txt', 'text/plain; charset=utf-8'),
    ],
  },
]);

/** The suffix of a pointer file: `basemap.mp3.ptr` stands for `basemap.mp3`. */
export const POINTER_SUFFIX = '.ptr';
/** A companion record: `<data file>.companions.json`. */
const COMPANIONS_SUFFIX = '.companions.json';
/** A narration source record: `<file>.mp3.source.json`. */
const NARRATION_SOURCE_SUFFIX = '.source.json';
/** The suffixes of prepared companion files (src/files/prepared.ts): a zipped shapefile. */
const PREPARED_SUFFIXES: readonly string[] = ['.shp.zip'];

/** Every extension of a kind: each format's own, then its aliases. */
const extensionsOf = (kind: DataKind): string[] => kind.formats.flatMap((each) => [each.ext, ...each.aliases]);

const formatOf = (kind: DataKind, extension: string): DataFormat | null =>
  kind.formats.find((each) => each.ext === extension || each.aliases.includes(extension)) ?? null;

/** The data kind an extension (lowercase, with the dot) belongs to on any site, or null. */
const kindForAny = (extension: string): DataKind | null =>
  DATA_KINDS.find((kind) => formatOf(kind, extension) !== null) ?? null;

/** Whether a path names a pointer file: exactly `.ptr`, lowercase, as the engine looks for it. */
export const isPointerPath = (file: string): boolean => file.endsWith(POINTER_SUFFIX);

/** The pointer path of a file: `<file>.ptr`. */
export const pointerPathOf = (file: string): string => `${file}${POINTER_SUFFIX}`;

/** The file a pointer path stands for: `a.mp3.ptr` → `a.mp3`. */
export const pointedPathOf = (pointerPath: string): string => pointerPath.slice(0, -POINTER_SUFFIX.length);

/** A narration sidecar: `<…>.mp3.source.json`, the `.mp3` in any case (src/content/narration.ts). */
function isNarrationSidecar(file: string): boolean {
  if (!file.endsWith(NARRATION_SOURCE_SUFFIX)) return false;
  return file.slice(0, -NARRATION_SOURCE_SUFFIX.length).toLowerCase().endsWith('.mp3');
}

const isPreparedFile = (name: string): boolean =>
  PREPARED_SUFFIXES.some((suffix) => name.toLowerCase().endsWith(suffix));

/**
 * Whether a path is one the engine reads as something other than a data file: a companion record, a narration
 * sidecar, a prepared companion file or a pointer. Such a path never stands behind a pointer and never goes by
 * upload; a push carries it as it is.
 */
export function isReservedDataPath(file: string): boolean {
  if (file.endsWith(COMPANIONS_SUFFIX) || isNarrationSidecar(file) || isPointerPath(file)) return true;
  return isPreparedFile(path.posix.basename(file));
}

/**
 * The format of a data file a pointer may stand for (and that goes by upload when large), classified as the
 * engine's source layer does; null for a reserved path or an extension of no data kind.
 */
export function pointedFormatOf(file: string): DataFormat | null {
  if (isReservedDataPath(file)) return null;
  const extension = path.posix.extname(file).toLowerCase();
  const kind = kindForAny(extension);
  return kind && formatOf(kind, extension);
}

const PAGE_OR_IMAGE = /\.(md|png|jpe?g|gif|webp|avif)$/i;

/** The extensions `sources.push` takes besides pages and images: every data kind's, `.json`, `.zip` and `.ptr`. */
const DATA_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ...DATA_KINDS.flatMap(extensionsOf),
  '.json',
  '.zip',
  POINTER_SUFFIX,
]);

/** Whether `sources.push` of an engine with file layer slice 4d takes a file of this name. */
export const isPushedFile = (file: string): boolean =>
  PAGE_OR_IMAGE.test(file) || DATA_FILE_EXTENSIONS.has(path.posix.extname(file).toLowerCase());

/** Whether an engine without slice 4d takes it too: pages and images only. */
export const isPageOrImage = (file: string): boolean => PAGE_OR_IMAGE.test(file);

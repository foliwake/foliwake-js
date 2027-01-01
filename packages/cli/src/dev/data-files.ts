// The files of a deployed site that are no images, as an origin delivers them: data files, and files that are only
// downloaded. Ported from the engine's release formats (data-files.ts, download-only.ts and delivery-paths.ts of
// packages/release-formats, foliwake/foliwake), which this package cannot import; only what `dev --remote` needs. Keep
// them in step. The data kinds themselves are the generated ones of files/data-kinds.ts.
import { RESERVED_PREFIXES } from '@foliwake/site-check/formats/constants';

import { DOWNLOAD_EXT } from '../files/acceptance.js';
import { DATA_KINDS } from '../files/data-kinds.js';

const MIB = 1_048_576;

/** The longest range answered of a file that is sent in parts only. */
export const LONGEST_RANGE_BYTES = 2 * MIB;

/** Companion files (a zipped shapefile next to a GeoJSON file): never shown, only downloaded. */
const COMPANION = '.zip';

/** Files that are only downloaded, whatever extension the author's file had. */
const DOWNLOAD_ONLY = `.${DOWNLOAD_EXT}`;

const DATA_TYPES: Readonly<Record<string, string>> = Object.fromEntries([
  ...DATA_KINDS.flatMap(({ formats }) => formats.map(({ ext, contentType }) => [ext, contentType])),
  [COMPANION, 'application/zip'],
]);

/** Every extension of these files, with its dot. */
export const FILE_EXTENSIONS: readonly string[] = [...Object.keys(DATA_TYPES), DOWNLOAD_ONLY];

/** The media type a file is sent with. */
export const fileTypeOf = (extension: string): string => DATA_TYPES[extension] ?? 'application/octet-stream';

/** Bytes that nobody checked: a browser must never show or run them in the origin of the site. */
const DOWNLOAD_ONLY_POLICY: Readonly<Record<string, string>> = Object.freeze({
  'Content-Type': 'application/octet-stream',
  'Content-Disposition': 'attachment',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
});

/** The type and the policy of a file, for an answer with `status`. One that is only downloaded has them in each. */
export function filePolicy(extension: string, status: number): Readonly<Record<string, string>> {
  if (extension === DOWNLOAD_ONLY) return DOWNLOAD_ONLY_POLICY;
  if (status === 416) return {};
  const type = { 'Content-Type': fileTypeOf(extension) };
  return extension === COMPANION ? { ...type, 'Content-Disposition': 'attachment' } : type;
}

/** A larger indexed file is sent in parts only: one range with both ends, and never the whole file. */
const INDEXED = '.fwix';
const INDEXED_WHOLE_BYTES = 8 * MIB;

/** Whether files of this extension are sent in parts only above some size. */
export const hasPartsRule = (extension: string): boolean => extension === INDEXED;

/** Whether a file of this extension and size is sent in parts only. */
export const isPartsOnly = (extension: string, size: number): boolean =>
  hasPartsRule(extension) && size > INDEXED_WHOLE_BYTES;

/** What an origin answers (403) to a request for the whole of such a file. */
export const PARTS_ONLY_REFUSAL = [
  'This file is sent in parts only:',
  `ask for one range with both ends, at most ${LONGEST_RANGE_BYTES} bytes.\n`,
].join(' ');

// The asset prefix of a site (`delivery.assetPrefix` of site.yaml): page-like segments, then one that begins with `_`.
const SEGMENT = '[a-z0-9]+(?:[-_][a-z0-9]+)*';
const PREFIXED_MEDIA = new RegExp(`^((?:/${SEGMENT})*/_${SEGMENT})(/media/.+)$`);
const PREFIX_MAX_LENGTH = 100;

const isReserved = (path: string): boolean =>
  RESERVED_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/** The default form (`/media/…`) of a media path under an asset prefix (`/news/_fw/media/…`); any other as it is. */
export function unprefixedMediaPath(pathname: string): string {
  const [, prefix = '', rest = ''] = PREFIXED_MEDIA.exec(pathname) ?? [];
  const isPrefix = prefix !== '' && prefix.length <= PREFIX_MAX_LENGTH && !isReserved(prefix);
  return isPrefix ? rest : pathname;
}

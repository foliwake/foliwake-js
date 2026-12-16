// @foliwake/indexed-file: writes and checks indexed files (`.fwix`, format 2) from a Node.js script. format/ is the
// engine's own implementation of the format, copied by tools/indexed-writer-sync.mjs; here is the part of it that a
// script needs, with files on disk around it. The whole of it, `@foliwake/indexed-file/format`, is for Foliwake's own
// commands and may change with any release.
export { buildIndexedFile, type BuildFileOptions, type BuiltFile } from './build-file.js';
export { openFileSource, type FileSource } from './file-source.js';
export { IndexedFileError, type IndexedFileErrorCode } from './format/errors.js';
export type { JsonValue } from './format/canonical-json.js';
export { geoCell } from './format/geo.js';
export type { Header } from './format/header.js';
export { compareBytes, encodeKey, type GeoPoint, type KeyValue } from './format/keys.js';
export type { Column, ColumnType, KeyComponent, Meta, PayloadKind } from './format/meta.js';
export type { OpenOptions, RangeSource } from './format/open.js';
export { openIndexedFile, type FoundRecord, type IndexedFile, type ScanOptions } from './format/reader.js';
export type { FileRecord } from './format/records.js';
export { rowKey, type Row } from './format/rows.js';
export { verifyIndexedFile, type VerifyOptions, type VerifyReport } from './format/verify.js';
export {
  IndexedFileWriter,
  WRITER_PROFILE,
  type MetaInput,
  type RecordSource,
  type Sink,
  type WriterOptions,
  type WriterResult,
} from './format/writer.js';
export { encodeGroup, encodeRow } from './rows.js';

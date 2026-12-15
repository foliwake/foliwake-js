// @foliwake/client/indexed-file: reads records of a Foliwake indexed file (.fwix) in the browser, by key, with HTTP
// range requests. Everything that knows the format's bytes is in format/, copied from the engine's implementation
// (tools/indexed-file-sync.mjs).
export { openIndexedFile } from './reader.js';
export { dataLinks, type DataLink } from './data-links.js';
export { IndexedFileError, type IndexedFileErrorCode } from './errors.js';
export type * from './types.js';

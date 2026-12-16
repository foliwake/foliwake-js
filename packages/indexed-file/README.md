# @foliwake/indexed-file

<!-- usage -->

An indexed file (`.fwix`) holds many records, sorted by key, in one static file. A page finds one record among millions
with a few small range requests, and no server takes part beyond the one that serves the file. This package **writes
and checks** such files from a Node.js script. In the browser,
[`@foliwake/client/indexed-file`](https://sdk.foliwake.org/reference/packages/client) reads them.

**Your data is a CSV or JSONL file?** Then you need no script and not this package:
[`npx foliwake index build data.csv --key id --out data.fwix`](https://sdk.foliwake.org/reference/packages/cli) makes
the file.
Write a script when the records come from elsewhere, or when a page wants payloads of your own format.

## Install

```sh
npm install --save-dev @foliwake/indexed-file
```

Node.js 22.22 or later. One dependency, `fflate`, the compressor. It works offline and needs no Foliwake server, no
sign-in and no configuration.

## Minimal example

```ts
import { buildIndexedFile, encodeRow, rowKey, type MetaInput } from '@foliwake/indexed-file';

const meta: MetaInput = {
  key: [{ name: 'id', type: 'string' }],
  payload: 'row-json/1',
  columns: [
    { name: 'id', type: 'string' },
    { name: 'city', type: 'string' },
  ],
  tag: 'stores/1',
};
const rows = [
  { id: 'a1', city: 'Batumi' },
  { id: 'b7', city: 'Tbilisi' },
];
const records = rows.map((row) => ({ key: rowKey(meta.key, row), payload: encodeRow(meta, row) }));

const { bytes, sha256 } = await buildIndexedFile('content/data/stores.fwix', { meta, records });
console.log(`${bytes} bytes, SHA-256 ${sha256}`);
```

`tag` is a name and a version of your own for what the records mean. A page asks for the tags it understands.

## Examples

### Gigabytes: stream the records

`records` may be an async generator. The build holds one data block and one index page in memory, however many records
there are. While it runs, the disk needs twice the size of the file, in the folder of the file. Here the payloads are
bytes of your own format (`payload: 'bytes'`):

```ts
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

import { buildIndexedFile, encodeKey, type FileRecord, type MetaInput } from '@foliwake/indexed-file';

const meta: MetaInput = { key: [{ name: 'word', type: 'string' }], payload: 'bytes', tag: 'word-counts/1' };
const utf8 = new TextEncoder();

/** Lines `word<TAB>count`, sorted by the bytes of the word (`LC_ALL=C sort`). */
async function* records(): AsyncGenerator<FileRecord> {
  for await (const line of createInterface({ input: createReadStream('counts.tsv') })) {
    const [word = '', count = ''] = line.split('\t');
    yield { key: encodeKey(meta.key, [word]), payload: utf8.encode(count) };
  }
}

await buildIndexedFile('content/data/words.fwix', { meta, records: records(), blockSize: 65_536 });
```

Records must come in strictly rising order of their keys, each key once. The order is the one of the bytes, so sort
small data with `compareBytes(a.key, b.key)`, and large data with a tool that compares bytes.

### Check a file, or read it in a script

```ts
import { encodeKey, openFileSource, openIndexedFile, verifyIndexedFile } from '@foliwake/indexed-file';

const source = await openFileSource('content/data/stores.fwix');
const { records, meta } = await verifyIndexedFile(source); // every index page, block and payload; throws when damaged
console.log(`${records} records`);

const file = await openIndexedFile(source, { accept: ['stores/1'] });
const found = await file.get(encodeKey(meta.key, ['b7']));
console.log(found && new TextDecoder().decode(found.payload));
await source.close();
```

`npx foliwake index verify content/data/stores.fwix` does the same check in a terminal.

### Stop a long build with Ctrl-C

A `signal` stops the build and removes what it has written, also while it waits for the next record:

```ts
import { buildIndexedFile, type FileRecord, type MetaInput } from '@foliwake/indexed-file';

declare const meta: MetaInput;
declare const records: AsyncIterable<FileRecord>;

const stop = new AbortController();
process.once('SIGINT', () => stop.abort(new Error('Stopped.')));
await buildIndexedFile('content/data/words.fwix', { meta, records, signal: stop.signal });
```

The build then rejects with your error. It calls `return()` of your generator and does not wait for it: a generator that
waits for something that never comes is left alone, so close your own files and connections too. Once the file has its
name the build has succeeded, and a later signal changes nothing.

### Send the parts somewhere else

`IndexedFileWriter` is the writer without a disk: it hands over each compressed block as soon as it is full. The index
is complete only at the end, though it comes first in the file. So the order of the file is `head`, then the leaf pages
when `header.levels` is 2, then the data blocks:

```ts
import { encodeKey, IndexedFileWriter, type MetaInput } from '@foliwake/indexed-file';

const meta: MetaInput = { key: [{ name: 'id', type: 'u32' }], payload: 'bytes', tag: 'demo/1' };
const blocks: Uint8Array[] = [];
const leaves: Uint8Array[] = [];
const writer = new IndexedFileWriter({
  meta,
  onData: (block) => void blocks.push(block),
  onLeaf: (page) => void leaves.push(page),
});
for (let id = 1; id <= 1000; id += 1) {
  await writer.add(encodeKey(meta.key, [id]), Uint8Array.of(id % 256));
}
const { head, header } = await writer.finish();
const file = Buffer.concat([head, ...(header.levels === 2 ? leaves : []), ...blocks]);
console.log(file.length === header.fileSize);
```

## Good to know

- **Everything in the file is public** once a page links it: anybody with its address can read every record. Leave out
  what nobody should see. `foliwake index build` asks which columns may be published; this package does not.
- `buildIndexedFile` writes into a hidden folder next to the file, reads the result back whole, and only then gives it
  its name. Until then the file that was there before stays as it is, whatever happens. When the build ends or fails,
  the folder is removed. If that is impossible, `scratchLeft` names it after a build that succeeded, and after one that
  failed the message of the error does, when that is an `Error` whose message can be changed.
- The package handles no signals: what Ctrl-C does is up to your program. Without more, it ends the program, the file
  that was there before stays, and the hidden folder (`.<file>.staging-…`) is left for you to delete. A
  [`signal`](#stop-a-long-build-with-ctrl-c) removes it.
- A new file gets the permissions that your program gives every file (its umask). A file that is replaced passes on its
  owner, its group and its permission bits. When your program may not give the new file the same owner and group, the
  build fails and nothing is replaced: write to another name, or remove the old file first. Access lists are not copied.
- The same records, meta and block size give the same bytes on every computer, and the bytes `foliwake index build`
  would write.
- Small blocks (4 KiB) make one lookup cheap; large ones (up to 1 MiB) make the file smaller and its index shorter. A
  file of gigabytes may need 64 KiB or more: the writer says so when its index gets too large.
- Every refusal of the format is an `IndexedFileError` with a `code` (`INVALID_INPUT`, `DAMAGED`, `NOT_FWIX`,
  `UNSUPPORTED_VERSION`, `INCOMPATIBLE_TAG`). No message holds a key or a payload.
- The format is a [draft](https://github.com/foliwake/foliwake): files written today may need a new build before it is
  final.
- `@foliwake/indexed-file/format` is the whole format code, for Foliwake's own commands. It may change with any release.

The code in `src/format/` is the Foliwake engine's own ([foliwake/foliwake](https://github.com/foliwake/foliwake),
Apache-2.0), copied without changes to what it does.

## Compatibility

| Indexed files | format 2 (`fwix/2`), writer profile `fwix-writer/1` |
| --- | --- |
| Node.js | 22.22 or later; no worker threads, no native code |
| Other `@foliwake/*` packages | install the same exact version |

<!-- usagestop -->

## API

<!-- api -->

<!-- Generated by `pnpm packages:reference` from the type declarations; do not edit by hand. -->

### `@foliwake/indexed-file`

**Functions and components**

#### `buildIndexedFile()`

Builds one indexed file from records in key order, reads it back whole to check it, and only then gives it its name `out`, in place of a file that has the name already. When a record is refused, the disk is full or `signal` stops the build, `out` is as it was before. The folder of `out` must exist.

```ts
function buildIndexedFile(out: string, options: BuildFileOptions): Promise<BuiltFile>
```

**Returns** `Promise<BuiltFile>`

#### `compareBytes()`

```ts
function compareBytes(a: Uint8Array, b: Uint8Array): number
```

**Returns** `number`

#### `encodeKey()`

The key of `values` (one per component, in order). Refuses an empty key and one over 1 024 bytes.

```ts
function encodeKey(spec: readonly KeyComponent[], values: readonly KeyValue[]): Uint8Array
```

**Returns** `Uint8Array`

#### `geoCell()`

The cell of a point as a bigint of `bits` bits. Longitude 180 is written as −180; latitude 90 is the top row.

```ts
function geoCell(lat: number, lng: number, bits: number): bigint
```

**Returns** `bigint`

#### `openFileSource()`

Opens a file on disk for `openIndexedFile` and `verifyIndexedFile`.

```ts
function openFileSource(file: string): Promise<FileSource>
```

**Returns** `Promise<FileSource>`

#### `openIndexedFile()`

```ts
function openIndexedFile(source: RangeSource, options?: OpenOptions): Promise<IndexedFile>
```

**Returns** `Promise<IndexedFile>`

#### `rowKey()`

The key of a row under the meta's key spec.

```ts
function rowKey(key: KeyComponent[], row: Row): Uint8Array
```

**Returns** `Uint8Array`

#### `verifyIndexedFile()`

Checks a whole file; resolves with its counts or rejects with the first rule it breaks.

```ts
function verifyIndexedFile(source: RangeSource, options?: VerifyOptions): Promise<VerifyReport>
```

**Returns** `Promise<VerifyReport>`

**Classes**

#### `IndexedFile`

```ts
class IndexedFile
new IndexedFile()
```

| Member | Type | Description |
| --- | --- | --- |
| `open()` | `(source: RangeSource, options?: OpenOptions) => Promise<IndexedFile>` | Opens a file with one read of at most 65 536 bytes; header, meta and root index are checked. |
| `readonly header` | `Readonly<Header>` | The checked header (frozen). |
| `readonly meta` | `Readonly<Meta>` | The checked meta (frozen). |
| `get()` | `(query: Uint8Array) => Promise<FoundRecord \| null>` | The record with exactly `key`, or null. |
| `scan()` | `(options?: ScanOptions) => AsyncGenerator<FoundRecord>` | Records with `from` ≤ key &lt; `to`, in key order; stops when the caller stops or at `limit`. |

#### `IndexedFileError`

```ts
class IndexedFileError extends Error
new IndexedFileError(code: IndexedFileErrorCode, message: string)
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly code` | `IndexedFileErrorCode` |  |

#### `IndexedFileWriter`

```ts
class IndexedFileWriter
new IndexedFileWriter(options: WriterOptions)
```

| Member | Type | Description |
| --- | --- | --- |
| `#private` |  |  |
| `readonly meta` | `Meta` | The checked meta (frozen; the writer keeps it in a private field, so it cannot be replaced either). |
| `add()` | `(key: Uint8Array, payload: Uint8Array) => Promise<void>` | Adds one record. Keys must rise strictly and follow the key spec; a row payload must be a canonical row of the meta whose key is `key`; a record is at most 1 MiB. The writer keeps its own copy of the key. |
| `finish()` | `() => Promise<WriterResult>` | Closes the last block and leaf page and returns the head of the file. |

**Constants**

#### `encodeGroup`

The payload of the rows that share a key (`row-json-group/1`); no two may share the primary key.

```ts
const encodeGroup: (meta: MetaInput, rows: Row[]) => Uint8Array
```

#### `encodeRow`

The payload of one row (`row-json/1`): exactly the columns of the meta, each of its type or null.

```ts
const encodeRow: (meta: MetaInput, row: Row) => Uint8Array
```

#### `WRITER_PROFILE`

```ts
const WRITER_PROFILE = "fwix-writer/1"
```

**Interfaces**

#### `BuildFileOptions`

What to build.

```ts
interface BuildFileOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `meta` | `MetaInput` | What the keys and the payloads are, and the tag a reader can ask for. |
| `records` | `RecordSource` | The records in strictly rising key order (`compareBytes`); an async generator streams any number of them. |
| `blockSize?` | `number` | Uncompressed bytes of a data block: a power of two from 4 KiB to 1 MiB; 16 KiB when left out. |
| `signal?` | `AbortSignal` | Stops the build, also while it waits for the next record: it ends with the reason of the signal, and `out` is as it was. What is being written to the disk at that moment is finished first. `return()` of the records is called and not waited for. A build whose file has its name already has succeeded. |

#### `BuiltFile`

The file that was built and checked.

```ts
interface BuiltFile
```

| Member | Type | Description |
| --- | --- | --- |
| `sha256` | `string` | Its SHA-256, in hex. The same records, meta and block size always give the same file. |
| `bytes` | `number` |  |
| `records` | `number` |  |
| `blocks` | `number` |  |
| `levels` | `number` | Levels of the index: 1, or 2 for a large file. |
| `scratchLeft` | `string[]` | The staging folder, when the file was built and the folder could not be removed; mostly empty. |

#### `Column`

```ts
interface Column
```

| Member | Type | Description |
| --- | --- | --- |
| `name` | `string` |  |
| `type` | `ColumnType` |  |

#### `FileRecord`

```ts
interface FileRecord
```

| Member | Type | Description |
| --- | --- | --- |
| `key` | `Uint8Array` |  |
| `payload` | `Uint8Array` |  |

#### `FileSource`

A file that is open for reading; close it when you are done.

```ts
interface FileSource extends RangeSource
```

| Member | Type | Description |
| --- | --- | --- |
| `close()` | `() => Promise<void>` |  |

#### `FoundRecord`

```ts
interface FoundRecord extends FileRecord
```

| Member | Type | Description |
| --- | --- | --- |
| `rows` | `Row[] \| null` | The checked rows of a row payload (one, or the rows of a group); null for `bytes`. |

#### `GeoPoint`

A geo key part: the point; strings are decimal text as stored in a row.

```ts
interface GeoPoint
```

| Member | Type | Description |
| --- | --- | --- |
| `lat` | `number \| string` |  |
| `lng` | `number \| string` |  |

#### `Header`

```ts
interface Header
```

| Member | Type | Description |
| --- | --- | --- |
| `keyWidth` | `number` |  |
| `levels` | `1 \| 2` |  |
| `blockSize` | `number` |  |
| `metaBytes` | `number` |  |
| `rootBytes` | `number` |  |
| `leafBytes` | `number` |  |
| `dataBytes` | `number` |  |
| `recordCount` | `number` |  |
| `blockCount` | `number` |  |
| `leafCount` | `number` |  |
| `longestKey` | `number` |  |
| `fileSize` | `number` |  |
| `metaCrc` | `number` |  |

#### `Meta`

```ts
interface Meta
```

| Member | Type | Description |
| --- | --- | --- |
| `format` | `typeof FORMAT_NAME` |  |
| `key` | `KeyComponent[]` |  |
| `payload` | `PayloadKind` |  |
| `columns?` | `Column[]` |  |
| `primaryKey?` | `string[]` |  |
| `tag` | `string` |  |
| `writer` | `string` |  |

#### `OpenOptions`

```ts
interface OpenOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `accept?` | `readonly string[]` | Tags the caller understands; another tag is INCOMPATIBLE_TAG. Omitted: any tag. |

#### `RangeSource`

Random access to the bytes of one file. `read` must give exactly `length` bytes or fail.

```ts
interface RangeSource
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly size` | `number` |  |
| `read()` | `(offset: number, length: number) => Promise<Uint8Array>` |  |

#### `ScanOptions`

```ts
interface ScanOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `from?` | `Uint8Array` | First key, inclusive. |
| `to?` | `Uint8Array` | End key, exclusive. |
| `limit?` | `number` |  |

#### `VerifyOptions`

```ts
interface VerifyOptions extends OpenOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `onProgress?` | `(blocksChecked: number, recordBytes: number) => void` | Called after each block with the blocks checked so far and the bytes of their records (keys and payloads, as inflated). What it throws ends the check, so a caller can bound the work a small, highly compressed file makes. |

#### `VerifyReport`

```ts
interface VerifyReport
```

| Member | Type | Description |
| --- | --- | --- |
| `header` | `Header` |  |
| `meta` | `Meta` |  |
| `records` | `number` |  |
| `blocks` | `number` |  |
| `leaves` | `number` |  |

#### `WriterOptions`

```ts
interface WriterOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `meta` | `MetaInput` |  |
| `blockSize?` | `number` |  |
| `onData` | `Sink` | Receives each compressed data block, in order; it owns the buffer (it may keep or transfer it). |
| `onLeaf` | `Sink` | Receives each compressed leaf page, in order, and owns it. Leaf pages are part of the file only when it has two levels. |

#### `WriterResult`

```ts
interface WriterResult
```

| Member | Type | Description |
| --- | --- | --- |
| `head` | `Uint8Array` | Header, meta and root index: the first bytes of the file. |
| `header` | `Header` |  |
| `meta` | `Meta` |  |

**Types**

#### `ColumnType`

```ts
type ColumnType = (typeof COLUMN_TYPES)[number]
```

#### `IndexedFileErrorCode`

```ts
type IndexedFileErrorCode = 'NOT_FWIX' | 'UNSUPPORTED_VERSION' | 'INCOMPATIBLE_TAG' | 'DAMAGED' | 'INVALID_INPUT'
```

#### `JsonValue`

```ts
type JsonValue = null | boolean | number | string | JsonValue[] | {
    [key: string]: JsonValue;
}
```

#### `KeyComponent`

```ts
type KeyComponent = {
    name: string;
    type: 'string';
} | {
    name: string;
    type: IntegerKeyType;
} | {
    name: string;
    type: 'bytes';
    width: number;
} | {
    name: string;
    type: 'geo';
    scheme: typeof GEO_SCHEME;
    bits: number;
    lat: string;
    lng: string;
}
```

#### `KeyValue`

```ts
type KeyValue = string | number | Uint8Array | GeoPoint
```

#### `MetaInput`

The meta a caller gives: everything but the format and the writer profile, which the writer sets.

```ts
type MetaInput = Omit<Meta, 'format' | 'writer'>
```

#### `PayloadKind`

```ts
type PayloadKind = (typeof PAYLOAD_KINDS)[number]
```

#### `RecordSource`

```ts
type RecordSource = Iterable<FileRecord> | AsyncIterable<FileRecord>
```

#### `Row`

```ts
type Row = {
    [column: string]: JsonValue;
}
```

#### `Sink`

```ts
type Sink = (chunk: Uint8Array) => void | Promise<void>
```

<!-- apistop -->

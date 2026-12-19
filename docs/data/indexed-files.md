# Read an indexed file

An indexed file (`.fwix`) holds many records in one static file, sorted by key.
The reader `@foliwake/client/indexed-file` finds a record in it with HTTP range requests: the browser asks for a few
kilobytes of the file, not for all of it.

This page covers the reading. [Data files on a page](/data/datasets) shows how to build such a file, link it and
bundle the reader into a site.

The reader is in `@foliwake/client` 0.16.0 and newer.

The examples read the two files of that guide: `airports.fwix` with the key `code`, and `airports-by-country.fwix`
with the key `country`, `code`. Build the second one like the first, with
`--file airports-by-country --out content/data/airports-by-country.fwix`.

In a site's block, import from your bundled copy (`../../scripts/vendor/indexed-file.js`).
In an app with a build step, import the package by name, as here.

## Open a file

```ts
import { openIndexedFile } from '@foliwake/client/indexed-file';

interface Airport { code: string; name: string; country: string; runways: number | null }

export const openAirports = (url: string) =>
  openIndexedFile<Airport>(url, { accept: ['airports-by-country/1'] });
```

Open a file once and keep it: it remembers what it has read. It holds no connection, so there is nothing to close.

- `url` comes from [the link on the page](/data/datasets#find-the-file-from-code).
- `accept` lists the tags your code understands. A file with another tag is refused with `INCOMPATIBLE_TAG`,
  before your code meets columns it does not know.
- The type argument is your promise, like a type cast. The reader checks rows against the columns the file states,
  not against your type. A column that is not `required` can be `null`, like `runways` here.

`file.meta` says what the file holds: `tag`, `key`, `columns`, `records` and `bytes`.

## Read

| You want | Call | Result |
| --- | --- | --- |
| one record by its key | `file.get(['DE', 'MUC'])` | the record, or `null` |
| several records by their keys | one `get` for each, together | see below |
| the records that begin with a part of the key | `file.prefix(['DE'])` | a page |
| … and then with some letters | `file.prefix(['DE'], { startsWith: 'F' })` | a page |
| … and then from a value on | `file.prefix(['DE'], { from: ['C'] })` | a page |
| a range of keys | `file.scan({ from: ['AU'], to: ['GE'] })` | a page; `to` is not included |
| all records of a range, one after another | `file.prefixEach(['AU'])`, `file.scanEach({ … })` | for `for await` |

### One record

```ts
import type { IndexedFile } from '@foliwake/client/indexed-file';

interface Airport { code: string; name: string; country: string; runways: number | null }

export async function nameOf(file: IndexedFile<Airport>, country: string, code: string): Promise<string | null> {
  const airport = await file.get([country, code]);
  return airport?.name ?? null;
}
```

With the example file, `nameOf(file, 'DE', 'MUC')` gives `Munich`.

### Several records

There is no call for a list of keys. Call `get` for each of them together:

```ts
import type { IndexedFile } from '@foliwake/client/indexed-file';

export const several = <Value>(file: IndexedFile<Value>, keys: string[][]): Promise<(Value | null)[]> =>
  Promise.all(keys.map((key) => file.get(key)));
```

Keys that lie in the same block of the file share one request.
When you can guess what the visitor asks next, `file.prefetch(keys)` reads it in the background.
It takes at most 1,000 keys, or a range, and reads at most 256 KiB unless you allow more.

### A page of records

`prefix` and `scan` give one page: `{ rows, complete, next }`.

```ts
import type { IndexedFile } from '@foliwake/client/indexed-file';

interface Airport { code: string; name: string; country: string; runways: number | null }

export async function listCountry(file: IndexedFile<Airport>, country: string, after?: string) {
  const page = await file.prefix([country], { limit: 2, ...(after ? { after } : {}) });
  for (const { code, name } of page.rows) console.log(code, name);
  return page.next; // null after the last page; else pass it as `after` to go on
}
```

For `DE` the first page prints `BER Berlin Brandenburg` and `FRA Frankfurt`, the second `MUC Munich`.

A page ends at `limit` (100 unless you set it) or when its `budget` is used: 8 requests or 1 MiB unless you set it.
So a page can be shorter than `limit`. Only `complete` says that there is nothing more.
The budget is not a hard limit: a page always reads on until it has its first record.

### All records of a range

```ts
import type { IndexedFile } from '@foliwake/client/indexed-file';

interface Airport { code: string; name: string; country: string; runways: number | null }

export async function codesOf(file: IndexedFile<Airport>, country: string, signal: AbortSignal): Promise<string[]> {
  const codes: string[] = [];
  for await (const { value } of file.prefixEach([country], { signal })) codes.push(value.code);
  return codes;
}
```

The loop reads one block of the file at a time, and stops reading when you leave it.

## Keys

A key is a list with one value for each part, in the order of the dataset document.

- `get` needs every part. `prefix`, and `from` and `to` of `scan`, take the first parts, from the left.
  So with the key `country`, `code` you can list a country, but you cannot find `MUC` without its country.
  For that, build a second file with the key `code`.
- Each part of `prefix` matches whole: `['D']` does not match `DE`. `startsWith` matches the beginning of the next part.
- A text column takes text, a date column text such as `'2026-12-15'`, an `int` column a number.
  Numbers and dates are in their natural order.
- Upper and lower case differ: `tbs` does not find `TBS`. To ignore case, put a column in lower case into your table,
  use it in the key, and lower the visitor's input too.
- Two rows with one key stop the build. Add a column to the key, or build a file of groups.

### Several rows under one key

A file of groups keeps all rows with the same key in one record. Add it to `files` in the dataset document.
`primaryKey` is required: it tells the rows of a group apart, and orders them.

```json
{
  "name": "airports-of-country",
  "key": ["country"],
  "payload": "row-json-group/1",
  "primaryKey": ["code"],
  "tag": "airports-of-country/1"
}
```

`get` then gives a list of rows:

```ts
import { openIndexedFile } from '@foliwake/client/indexed-file';

interface Airport { code: string; name: string; country: string; runways: number | null }

export async function airportsOf(url: string, country: string): Promise<Airport[]> {
  const file = await openIndexedFile<Airport[]>(url, { accept: ['airports-of-country/1'] });
  return (await file.get([country])) ?? [];
}
```

Use groups when the page needs the whole group, and a key with more parts when it needs pages of it.

## Cancel a read

Every call takes an `AbortSignal`. An aborted read rejects with the reason of the signal: an `AbortError`, unless you
gave `abort()` a reason of your own. So ask `signal.aborted`, as the example does, not for the name of the error.
`prefetch` is the exception: it ends quietly when it is aborted or when a request fails. Like every call, it rejects
a wrong argument, such as more than 1,000 keys.

Abort the last lookup when the visitor asks for something else, and when the block goes away.
Otherwise a slow old answer can replace a newer one.
[The block of the guide](/data/datasets#_7-the-block) does both.

- The signal of `openIndexedFile` covers the opening only.
- When two calls wait for the same part of the file, aborting one does not stop the other.
- When nobody waits for a request any more, it is aborted.

## What a read costs

| | Requests | Bytes |
| --- | --- | --- |
| open | 1 | 64 KiB, or the whole file if it is smaller |
| first `get` in a part of the file | 1, or 2 in a very large file; 0 if the opening brought it | one compressed block, and in a very large file one page of its index |
| another `get` in a part that is still in memory | 0 | 0 |

A block holds up to 16 KiB of records before compression, unless you build the file with another `--block-size`.
A larger record gets a block of its own.

`file.stats` counts what the open file has cost so far. These are the numbers of a chess file with 2,320,725 records in
31.5 MB, which the [guide of the chess demo](https://showroom.foliwake.org/chess/how-this-is-made) builds:

| After | `requests` | `bytes` | `cacheHits` |
| --- | --- | --- | --- |
| `openIndexedFile(url)` | 1 | 65,536 | 0 |
| the first `get` | 2 | 77,567 | 0 |
| the same `get` again | 2 | 77,567 | 1 |
| a `get` elsewhere in the file | 3 | 89,609 | 1 |

The open file keeps up to 256 parts or 32 MiB in memory, and drops the ones that were not used for the longest time.
The browser's own cache does not keep the parts, so the next visit reads them again.

## When a read fails {#errors}

The reader throws an `IndexedFileError` with a `code`. Its `message` is for you, not for the visitor.

| `code` | What happened | For the visitor | Your code |
| --- | --- | --- | --- |
| `HTTP`, `status` is `null` | no connection, or the browser blocked the request (another origin, a policy) | try again when online | keep the page usable, offer a retry |
| `HTTP` with a `status` | the server refused: 404 no such file, 403 not allowed in this form, 5xx a problem of the server | the data is not available now | offer a retry |
| `RANGE_NOT_SUPPORTED` | something between the page and the file does not pass range requests on | the data is not available now | fix the proxy or the server |
| `FILE_CHANGED` | the address now gives another file | the data was replaced | open the file again |
| `INCOMPATIBLE_TAG` | the file is of another kind or version than your code knows | the data cannot be shown | release the code and the file that fit together |
| `UNSUPPORTED_VERSION` | the file's format is newer or older than the reader | the data cannot be shown | build the file again or update the reader |
| `NOT_FWIX`, `DAMAGED` | the bytes are not a correct indexed file | the data cannot be shown | check it with `index verify`, publish it again |
| `TOO_LARGE` | only with `whole: true`: the file is over `maxWholeBytes` | the data cannot be shown | read it without `whole` |
| `INVALID_ARGUMENT` | a mistake in the call: a missing key part, a number for text, an empty key | none, if you check the input | fix the code |

A key that the file does not have is not an error: `get` gives `null`, and a page has no rows.

On a published page `FILE_CHANGED` does not happen, because the address is made from the file's content.
You can meet it in `foliwake dev` after you build the file again: reload the page.

Most blocks need only a few messages:

```ts
import { IndexedFileError } from '@foliwake/client/indexed-file';

export type Problem = 'offline' | 'unavailable' | 'changed' | 'broken';

/** What to tell the visitor about a failed read. An abort or a mistake in the code is thrown on. */
export function problemOf(error: unknown): Problem {
  if (!(error instanceof IndexedFileError)) throw error;
  switch (error.code) {
    case 'HTTP': return error.status === null ? 'offline' : 'unavailable';
    case 'RANGE_NOT_SUPPORTED': return 'unavailable';
    case 'FILE_CHANGED': return 'changed';
    case 'INVALID_ARGUMENT': throw error;
    default: return 'broken';
  }
}
```

Offer a retry for `offline`, `unavailable` and `changed`. After `changed`, and after a failed opening, call
`openIndexedFile` again: do not keep a promise that was rejected.
The text that the author wrote stays on the page in every case.

## Outside a block: in an app {#in-an-app}

The reader is plain browser code and works with any framework. The question is the address.

**The file must come from the app's own origin.** A Foliwake site sends no `Access-Control-Allow-Origin` with its data
files, and no setting of Foliwake adds it. A page on `https://app.example.org` that opens a file on `https://site.example.org`
gets `HTTP` with `status: null`. A `fetch` of a GeoJSON file fails in the same way.

**The packages do not pass data files on.** In 0.16.0 the media proxies of `@foliwake/server` and `@foliwake/next` serve
pictures only. In a [page shown in your app](/embed/any-framework), the link of a data file stays
`/media/<hash>.fwix`, an address that your app does not answer.

So answer it with a route of your own. This one works on any server with the Web Fetch API:

```ts
const ORIGIN = 'https://site.example.org'; // the live site
const KEY = /^[0-9a-f]{64}\.(fwix|geojson)$/;
const HEADERS = ['content-type', 'content-range', 'etag'];

type MayRead = (request: Request) => boolean | Promise<boolean>;

/** GET /media/<key>: a data file of the site for a visitor who may read it. */
export async function dataFile(request: Request, key: string, mayRead: MayRead): Promise<Response> {
  const headers = new Headers({ 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
  if (!KEY.test(key)) return new Response(null, { status: 404, headers });
  if ((await mayRead(request)) !== true) return new Response(null, { status: 403, headers });
  const range = request.headers.get('range');
  const answer = await fetch(`${ORIGIN}/media/${key}`, {
    headers: range ? { range } : {},
    redirect: 'error',
    signal: request.signal,
  });
  for (const name of HEADERS) {
    const value = answer.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(answer.body, { status: answer.status, headers });
}
```

- **`mayRead` is your app's own check, and it comes first.** If the site is behind a password, or the app shows the page
  only to some visitors, the same people may read the file, and nobody else. Otherwise the route opens the file to
  everyone. Pass `() => true` only for data that is public on the site itself.
- Keep `private, no-store`, so that no shared cache gives the file to somebody who may not read it. For a public file
  you can pass on the site's own `cache-control`.
- If the live site needs a credential, add it to the request here, on the server, never in the browser.
- The route must pass `Range` on, and give back the status `206` and `Content-Range` unchanged. Nothing on the way may
  compress the answer.
- It serves live files. Files of a preview need the preview's credential and a check that the visitor is an author.
- With `rewriteLink`, or the `mount` option of `@foliwake/next`, the address gets your prefix too:
  `/lessons/media/<hash>.fwix`. Put the route there, or leave links that begin with `/media/` as they are.

**Content-Security-Policy.** The reader needs `connect-src 'self'` and nothing else. The policy of
`foliwakeCsp`, and the one that a Foliwake site sends with `delivery.csp: strict`, have it.

**Files from another server.** The reader works with any server that answers range requests correctly, also on another
origin. The [package reference](/reference/packages/client#read-an-indexed-file) lists the headers it needs.
Read files only from a server that you trust like your own: the reader finds damage, not forgery.

## Options

Options of `openIndexedFile`, all optional:

| Option | Default | What |
| --- | --- | --- |
| `accept` | any tag | the tags your code understands |
| `signal` | none | aborts the opening |
| `cacheBlocks`, `cacheBytes` | 256, 32 MiB | what the open file keeps in memory |
| `parallel` | 4 | requests that `prefetch` runs at once, at most 16 |
| `prefetchBudgetBytes` | 256 KiB | what one `prefetch` may read |
| `whole` | `false` | load the whole file with one request, and answer every call from memory |
| `maxWholeBytes` | 8 MiB | the largest file that `whole` accepts |

Use `whole` for a small file of which the page needs most records.
A Foliwake site refuses to send an indexed file over 8 MiB whole (403), so a higher `maxWholeBytes` does not help there.

The full API with its types is in the [reference of `@foliwake/client`](/reference/packages/client#foliwake-client-indexed-file).

Browsers: Chrome and Edge 111, Safari 16.4, Firefox 119, or newer. Tested in Chrome.

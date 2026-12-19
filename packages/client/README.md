# @foliwake/client

Part of [Foliwake](https://foliwake.org), which publishes websites from Drupal, Google Docs, Google Drive or Git as
fast, finished pages that keep running without the CMS.

<!-- usage -->

`@foliwake/client` shows a prepared Foliwake page inside any browser app and mounts the page's blocks (its
interactive parts) from the page's own code release. It has no framework dependency: it works with plain
DOM code, and it is the base of `@foliwake/react` and of any adapter you write for another framework (Vue,
Svelte, a web component). Use it directly when your app is not a React app; in a React or Next app use
`@foliwake/react` or `@foliwake/next` instead, which wrap it.

The page itself is prepared on your server (`preparePage` of `@foliwake/server`, or `readPage` of
`@foliwake/next`) and handed to the browser as a `FoliwakePageData` object. The page mounting never talks to a
Foliwake origin: it imports the blocks module from your app's own code proxy (a same-origin URL).

A second entry, `@foliwake/client/indexed-file`, [reads records of an indexed data file](#read-an-indexed-file) with
range requests. It is independent of the page mounting; a bundle that imports only one does not carry the other.

## Install

The packages are published on npm (npmjs.com) under the `@foliwake` scope; no registry setup or token is
needed. Install an exact version, and use the same version for every `@foliwake/*` package:

```bash
pnpm add @foliwake/client@0.3.0
```

## Minimal example

```ts
import { mountFoliwakePage, type FoliwakePageData } from '@foliwake/client';

// Your server prepares the page (see @foliwake/server) and serves it as JSON.
const page = (await (await fetch('/api/page?path=/lessons/a')).json()) as FoliwakePageData;

const mount = mountFoliwakePage(document.querySelector<HTMLElement>('#lesson')!, {
  page,
  onStatus: (status) => console.log('blocks:', status), // mounting → ready | partial | static | error
  stylesheets: true, // add the blocks' stylesheets to <head>; removed with the last mount of the release
});

// When the view goes away (idempotent; no callback runs after it):
mount.dispose();
```

The element may be empty (the body is inserted) or already hold the body your server rendered (it is kept on
the first mount). If the page cannot get blocks (no code release, another contract major, a failing module),
the body stays readable, the status is `static` and `onError` says why.

## Examples

### Give blocks a host and save their answers

The host is your app's side of the blocks contract: labels for block chrome, analytics, and the members of an
extension your blocks speak. The core events are `ready` and `error`; name the other types you want in
`events`. A site with exercises types its host and events with `@foliwake/blocks-contract/assessment` (saved
answers, `answer` events). A function as `host` is read again at every access, so newer data takes effect
without a remount.

```ts
import { mountFoliwakePage, type FoliwakePageData } from '@foliwake/client';
import type { AssessmentEvents, AssessmentHostMembers, SavedAnswer } from '@foliwake/blocks-contract/assessment';

declare const page: FoliwakePageData;
const answers = new Map<string, SavedAnswer>();

const mount = mountFoliwakePage<AssessmentHostMembers, AssessmentEvents>(document.querySelector<HTMLElement>('#lesson')!, {
  page,
  host: () => ({
    mode: 'practice',
    labels: { check: 'Check', retry: 'Try again' },
    saved: (key) => answers.get(key) ?? null,
    track: (name, data) => console.debug('track', name, data),
  }),
  events: ['select', 'check', 'answer', 'reset', 'complete'],
  onEvent: (event) => {
    if (event.type !== 'answer') return;
    const { key, selected, correct } = event.detail;
    answers.set(key, { selected, correct });
    void fetch('/api/answers', { method: 'POST', body: JSON.stringify({ key, selected, correct }) });
  },
  onError: ({ code, message }) => console.warn(code, message),
});
```

### Change the page or the callbacks without leaking

`update()` passes new callbacks or host data (no remount). A `page` with another `identity` (a new body, code
release, channel or mode) disposes the old mount and mounts the new page on the pristine element. An
`AbortSignal` disposes the mount when your view's lifetime ends.

```ts
import { mountFoliwakePage, type FoliwakePageData } from '@foliwake/client';

declare const first: FoliwakePageData;
declare const next: FoliwakePageData;

const view = new AbortController();
const mount = mountFoliwakePage(document.querySelector<HTMLElement>('#lesson')!, { page: first, signal: view.signal });

mount.update({ host: { labels: { check: 'Prüfen' } } }); // latest wins, no remount
mount.update({ page: next });                            // another identity: dispose, then mount `next`
view.abort();                                            // same as mount.dispose()
```

### Listen to block events outside the mount

`subscribeBlockEvents` routes `<prefix>:<type>` events under any element to typed handlers, for example a
progress bar next to the page. The prefix is the config's `app.blocks.eventPrefix` (`clientSettings(config)`
on the server gives it to the browser); `types` names the event types besides the core `ready` and `error`.

```ts
import { subscribeBlockEvents } from '@foliwake/client';
import type { AssessmentEvents } from '@foliwake/blocks-contract/assessment';

const stop = subscribeBlockEvents<AssessmentEvents>(
  document.querySelector('#lesson')!,
  {
    answer: (event) => console.log(event.detail.key, event.detail.correct),
    complete: (event) => console.log('done:', event.detail.block),
    error: (event) => console.warn(event.detail.code),
  },
  { prefix: 'demo', types: ['answer', 'complete'] },
);
// later: stop()
```

### Wrap it as a custom element

An adapter for any framework has the same shape: mount on connect, `update` on changes, `dispose` on
disconnect, and use `pageIdentity(page)` as the framework's key.

```ts
import { mountFoliwakePage, type FoliwakeMount, type FoliwakePageData } from '@foliwake/client';

class FoliwakePageElement extends HTMLElement {
  #mount: FoliwakeMount | null = null;
  #page: FoliwakePageData | null = null;
  set page(page: FoliwakePageData) {
    this.#page = page;
    if (this.#mount) this.#mount.update({ page });
    else if (this.isConnected) this.connectedCallback();
  }
  connectedCallback() {
    if (this.#page && !this.#mount) this.#mount = mountFoliwakePage(this, { page: this.#page, shell: 'web-component', stylesheets: true });
  }
  disconnectedCallback() {
    this.#mount?.dispose();
    this.#mount = null;
  }
}
customElements.define('foliwake-page', FoliwakePageElement);
```

### Read an indexed file

An indexed file (`.fwix`) holds many records sorted by key in one static file. The reader opens it with one request
for the first 64 KiB, then fetches only the blocks a call needs. A block finds the file by its link:

```ts
import { dataLinks, openIndexedFile } from '@foliwake/client/indexed-file';

interface Departure { stop: string; day: number; time: number; trip: string }

export async function nextDepartures(block: Element, stop: string, signal: AbortSignal): Promise<Departure[]> {
  const link = dataLinks(block).find(({ name }) => name === 'departures.fwix');
  if (!link) return [];
  const file = await openIndexedFile<Departure>(link.url, { accept: ['departures/1'], signal });
  const page = await file.prefix([stop, 20261213], { from: [540], limit: 10, signal }); // from 09:00
  return page.rows;
}
```

Keys are lists of plain values, one per part of the file's key (`file.meta.key`):

```ts
import { openIndexedFile } from '@foliwake/client/indexed-file';

interface Store { name: string; id: string }
const file = await openIndexedFile<Store>('/media/stores.fwix', { accept: ['stores/1'] });

const store = await file.get(['ikea', '17']); // every part of the key: one record, or null
const page = await file.prefix([], { startsWith: 'ike', limit: 20, budget: { requests: 3 } });
if (!page.complete) await file.prefix([], { startsWith: 'ike', limit: 20, after: page.next });
for await (const { encodedKey, value } of file.scanEach({ from: ['a'], to: ['c'] })) {
  console.log(value.name, await file.get(encodedKey)); // the key of an iterated record is a key for `get`
}
void file.prefetch([['ikea', '18'], ['ikea', '19']]); // in the background, for later calls
console.log(store, file.stats); // { requests, bytes, cacheHits, aborted, transport, fallback }
```

- **A page** (`scan`, `prefix`) has `rows`, `complete` and `next`. It ends at `limit` or at its `budget`, which is never
  an error: pass `next` as `after` to go on. Every page that is not the last one has at least one row.
- **An iteration** (`scanEach`, `prefixEach`) gives `{ encodedKey, value }` for every record of the range. It reads
  nothing before the loop starts, then one block at a time; `limit` is the most records in all.
- **`prefix` matches its parts whole**: `['stop-12']` does not match `stop-123`. `startsWith` matches the beginning
  of the next part, as stored: fold the text the way the file's builder folded its keys.
- **Values**: a row, the rows of a group, or a `Uint8Array`, by the file's payload kind. The reader checks a row
  against the columns and the key the file itself states. The type argument is your assertion, like a type cast:
  nothing checks the values against it. List the tags you understand in `accept`, and validate the values yourself
  where a wrong shape would matter.
- **Cancellation**: every call takes a `signal`, and rejects with its reason: an `AbortError`, unless you abort with a
  reason of your own. An iteration gives no record after an abort. Callers that need the same block share one request,
  which is aborted when the last of them has gone. The signal of `openIndexedFile` covers the opening only.
- **`prefetch`** takes at most 1,000 keys, or a range. It rejects for a refused argument only: a failed or aborted read
  is silent, and the call that needs the block reports it.
- **Errors** are `IndexedFileError` with a `code`: `NOT_FWIX`, `UNSUPPORTED_VERSION`, `INCOMPATIBLE_TAG`, `DAMAGED`,
  `FILE_CHANGED`, `RANGE_NOT_SUPPORTED`, `TOO_LARGE`, `HTTP` (with `status`), `INVALID_ARGUMENT`.
- **The address must keep answering the same file.** A published Foliwake page links files by their hash, which does.
  At another address the reader compares the size and the strong `ETag` of every answer with those of the opening, and
  refuses another file with `FILE_CHANGED`: open it again. Without a strong `ETag` a change of the same size can go
  unnoticed and mix two versions, so use an address that never changes its file.
- **Redirects** are followed at the opening only, and later reads go to the address it led to. So an address like
  `/latest.fwix` may redirect to the current file.
- **The server** must answer `Range: bytes=a-b` with a `206`, a correct `Content-Range` and no `Content-Encoding`. No
  request asks for more than 1,048,679 bytes. Range requests go past the browser's HTTP cache; the open file keeps
  what it read in memory. A server may also offer [slices](#slices), which caches keep.
- **Another origin** must allow the page (`Access-Control-Allow-Origin`) and send
  `Access-Control-Expose-Headers: Content-Range, Content-Encoding, ETag`. Without the first nothing opens; without the
  others the reader cannot see an encoding or a changed `ETag`.
- **Trust**: the checks find damage, not forgery. Read files only from an origin you trust like the page's own.
- **Small files**: `{ whole: true }` reads the file with one plain GET, at most `maxWholeBytes` (8 MiB).
- **In a site's block**: the files of a code release import only each other and the block kit, so bundle the reader into
  a script of the site with your build (about 21 KB with gzip).

#### Slices

No cache keeps the answer to a range request. A server can therefore offer a large file in **slices** too: fixed parts
of 16 KiB, each at an address of its own below the file's, sent as a plain `200` that the browser and every cache on
the way may keep for a year. The reader uses them by itself where the server offers them; the calls stay the same.

- **When**: the opening ends at an address `/media/<sha256>.fwix`, below any prefix and without a query string; its
  answer has the strong `ETag` `"<the same sha256>"` and the header `X-Foliwake-Slices: 16k`; and you did not pass
  `slices: false`. In every other case the reader uses ranges, as with a server that knows no slices.
- **What is read**: a block or an index page of at most 16,384 bytes as the one or two slices that hold it, anything
  longer as one range. The opening is always a range. `get`, `prefetch` and the iterations use slices from their first
  read. A page (`scan`, `prefix`) has a budget that its first record may pass, so it reads exact ranges up to that
  record and slices behind it.
- **What it costs**: a first visit loads more bytes, because whole slices travel. A slice that a cache holds costs
  the server nothing, and one in the browser's own cache no request, also after a reload of the page.
- **Budgets and `parallel` hold as before**: a `prefetch` never asks for more than its budget, a page only as far as
  its first record needs. Before a read by slices the reader also sets aside one range, in case it has to fall back,
  and frees it when the slices were good. If that does not fit, it reads the range. So a page near its budget may hold
  fewer rows than by ranges; pass `next` as `after` as always. `parallel` counts reads, each of one or two requests.
- **Fallback**: when a slice answers with another status (a redirect too), a `Content-Encoding` or another length, or
  when its bytes are damaged, the reader reads the range instead and stays on ranges until the file is opened again.
  After damage it also tries once, if the budget allows, to load those slices past the browser's cache, which replaces
  a bad copy there when it succeeds. This goes on behind the answer: it waits for its turn among the `parallel`
  background reads, may then take 10 seconds, and ends with the signal of the call. A lost connection is an error, as
  before. `file.stats` has `transport` (`slices`, `ranges`, or `memory` when all of the file is there) and `fallback`
  (`status`, `encoding`, `length`, `damaged`, or null).
- **Not found out**: a wrong copy of a slice whose blocks are well formed. The checks of the format find damage only.

**If your app has a proxy of its own before the file's address**, nothing has to change: a proxy that drops
`X-Foliwake-Slices` gives ranges. To pass slices on:

- forward `X-Foliwake-Slices` and the unchanged strong `ETag` on the answers for the file, and keep
  `/media/<sha256>.fwix` as the end of its address in the browser;
- forward `GET` below that address, `…/<sha256>.fwix/slice/16k/<n>.bin`, with the answer's `Cache-Control`, its exact
  bytes, no `Content-Encoding` and no redirect; do not let a catch-all route answer it with a page;
- do not cache the file's own address: its answers are `no-store`, and the offer comes with them.

**A page of another origin** reads `X-Foliwake-Slices` only when `Access-Control-Expose-Headers` names it. Add it there
only if the slices are sent with `Access-Control-Allow-Origin` as well: without that each slice looks like a lost
connection to the page, which is an error and no fallback. `slices: false` keeps such a page on ranges.

### The import map of `@foliwake/block-kit`

Blocks import the block kit by the bare specifier `@foliwake/block-kit`. Before it imports a page's blocks
module, `mountFoliwakePage` makes sure the document has the import map of the page's code release (scoped to its code
path, so pages of two releases resolve their own kits): a map the server rendered (`@foliwake/next`) is used,
else one is added to `<head>`. `pageImportMap(page)` gives the map's text for your own server rendering
(`<script type="importmap" data-foliwake-code="${page.codeBase}">`).

```ts
import { ensureImportMap, pageImportMap, type FoliwakePageData } from '@foliwake/client';

declare const page: FoliwakePageData;
ensureImportMap(document, page); // what mountFoliwakePage does before the import (`nonce` option: its third argument)
export const text: string | null = pageImportMap(page);
```

A map added after the document's first module load is honoured only by browsers with multiple import maps
(Chrome 133+). Render it with the page on the server when you can, and do not `modulepreload` the release's
modules before it.

## Compatibility

| | |
| --- | --- |
| Browsers | ES2022 with dynamic `import()` (tested in Chrome) |
| Browsers, `/indexed-file` | Chrome and Edge 111, Safari 16.4, Firefox 119 or newer (tested in Chrome) |
| Indexed files | format 2 (`fwix/2`) |
| Blocks contract | `foliwake-blocks/2` (host minor 0) |
| Page data | from `@foliwake/server` or `@foliwake/next` of the same version |
| Frameworks | none required; React 19.2+ through `@foliwake/react` |

Importing the package on a server is safe: nothing touches the DOM before a call.

Changes per version, breaking ones marked: `CHANGELOG.md` in the package
(`node_modules/@foliwake/client/CHANGELOG.md`).

## Good to know

- Only `page.identity` remounts. Callbacks and host data are read at call time; every async step is
  abort-guarded; `dispose()` is idempotent and no callback runs after it. A second mount on the same element
  starts from the pristine body.
- Block stylesheets are counted per code release: with `stylesheets: true` they are added once and removed
  when the last mount of that release goes. `pageStylesheets(page)` (and `stylesheets: true`) link
  `components/<name>/<name>.css` for every block name on the page; it does not read the release's
  `components/components.json`, so a block without a stylesheet gets a link that answers 404 (harmless, but
  visible in the network panel). The server's preload hints (`page.preload` from `readPage`, entries with
  `as: 'style'`) list only the stylesheets that exist; render those yourself if the 404s matter.
- Lifecycle hooks (`hooks: { site, template }`, phases `beforeBlocks`, `afterFirstSection`, `lazy`, `delayed`)
  are an extension point. A hook gets a `signal` and must check it after each `await`; a running hook is not
  stopped by dispose.

## See also

- [`@foliwake/server`](https://www.npmjs.com/package/@foliwake/server): the server side that prepares the page
  and proxies its code and pictures.
- [`@foliwake/react`](https://www.npmjs.com/package/@foliwake/react): the React wrapper of this package.
- [`@foliwake/block-kit`](https://www.npmjs.com/package/@foliwake/block-kit): how a site writes its blocks.

License: Apache-2.0.

<!-- usagestop -->

## API

<!-- api -->

<!-- Generated by `pnpm packages:reference` from the type declarations; do not edit by hand. -->

### `@foliwake/client`

**Functions and components**

#### `acquireCss()`

Counts a mount of `codeRelease`; returns the release function (idempotent).

```ts
function acquireCss(doc: Document, codeRelease: string): () => void
```

**Returns** `() => void`

#### `createHost()`

The host a page's blocks receive. `init` (or what it returns) is read at every call. `base.shell` is the shell named when the app names none (default `'web'`; the React package passes `'react'`).

```ts
function createHost<Ext extends object = Record<never, never>>(init: HostInit<Ext> | (() => HostInit<Ext>), base: {
    signal: AbortSignal;
    page: FoliwakePageData;
    shell?: string;
}): CreatedHost<Ext>
```

| Parameter | Type | Description |
| --- | --- | --- |
| `init` | `HostInit<Ext> \| (() => HostInit<Ext>)` | The app's part of the host, or a function returning it (called at every member read). |
| `base` | `{ signal: AbortSignal; page: FoliwakePageData; shell?: string; }` | The mount's signal, the page and the default shell. |

**Returns** `CreatedHost<Ext>`: A host for `mountBlocks` (extension members optional, `CreatedHost<Ext>`): contract, signal, HTML contract and channel come from the page; `has(name)` is true for the optional members the app gave (core and extension alike).

#### `cssMounts()`

Mounts per code release in this document (tests, diagnostics).

```ts
function cssMounts(doc: Document): Record<string, number>
```

**Returns** `Record<string, number>`

#### `ensureImportMap()`

Adds the page's import map to the document's head unless a map for its code base that the browser read is there. `nonce`: the CSP nonce of the document (strategy `nonce`), set on the added map.

```ts
function ensureImportMap(doc: Document, page: Pick<FoliwakePageData, 'codeBase'>, nonce?: string): void
```

**Returns** `void`

#### `importBlocksModule()`

Imports a code release's blocks module from a same-origin URL at run time (bundlers leave the import alone). `mountFoliwakePage` calls it with `page.blocksUrl`.

```ts
function importBlocksModule(url: string): Promise<BlocksModule>
```

**Returns** `Promise<BlocksModule>`

#### `listenBlockEvents()`

Listens on `target` for the core event types and `types`; returns the function that removes the listeners (idempotent).

```ts
function listenBlockEvents<Events extends CoreEventDetails = BlockEvents, T extends BlockEventType<Events> = BlockEventType<Events>>(target: Element, prefix: string, deliver: (event: FoliwakeEvent<Events, DeliveredType<Events, T>>) => void, types?: readonly T[]): () => void
```

| Parameter | Type | Description |
| --- | --- | --- |
| `target` | `Element` |  |
| `prefix` | `string` | The event prefix (`app.blocks.eventPrefix`), without the colon. |
| `deliver` | `(event: FoliwakeEvent<Events, DeliveredType<Events, T>>) => void` | Called with each event; native events that are not `CustomEvent`s are ignored. |
| `types?` | `readonly T[]` | Event types of `Events` besides the core ones (an extension's, the site's own); `deliver` gets those and the core `ready` and `error`. |

**Returns** `() => void`

#### `mountFoliwakePage()`

Shows `options.page` in `element` and mounts its blocks from the page's own code release. Problems of the blocks (no code release, another contract, a failing module) go to `onError` / `onStatus`; the body stays.

```ts
function mountFoliwakePage<Ext extends object = Record<never, never>, Events extends CoreEventDetails = BlockEvents>(element: HTMLElement, options: FoliwakeMountOptions<Ext, Events>): FoliwakeMount<Ext, Events>
```

| Parameter | Type | Description |
| --- | --- | --- |
| `element` | `HTMLElement` | The element that holds (or will hold) the page body, already in the document. |
| `options` | `FoliwakeMountOptions<Ext, Events>` |  |

**Returns** `FoliwakeMount<Ext, Events>`: The mount: `update()` for new callbacks or another page, `dispose()` on unmount.

#### `pageIdentity()`

The key a framework adapter remounts on (its `key`): site, channel, path, ETag, code release, mode and a digest of the final body and its mount settings.

```ts
function pageIdentity(page: FoliwakePageData): string
```

**Returns** `string`

#### `pageStylesheets()`

The stylesheets of the body's blocks in its code release (for an adapter that renders them with the body).

```ts
function pageStylesheets(page: FoliwakePageData): {
    name: string;
    href: string;
    codeRelease: string;
}[]
```

**Returns** `{ name: string; href: string; codeRelease: string; }[]`

#### `subscribeBlockEvents()`

Block events under `target` to typed handlers by type. `handlers` may be a function returning the current handlers: it is read at event time (latest wins, no re-subscribe). Returns the unsubscribe function.

```ts
function subscribeBlockEvents<Events extends CoreEventDetails = BlockEvents, T extends BlockEventType<Events> = BlockEventType<Events>>(target: Element, handlers: FoliwakeEventHandlers<Events> | (() => FoliwakeEventHandlers<Events>), opts: {
    prefix: string;
    types?: readonly T[];
    signal?: AbortSignal;
}): () => void
```

| Parameter | Type | Description |
| --- | --- | --- |
| `target` | `Element` |  |
| `handlers` | `FoliwakeEventHandlers<Events> \| (() => FoliwakeEventHandlers<Events>)` |  |
| `opts` | `{ prefix: string; types?: readonly T[]; signal?: AbortSignal; }` | `prefix`: the event prefix, without the colon; `types`: event types besides the core ones; `signal`: aborting it unsubscribes. |

**Returns** `() => void`

**Constants**

#### `BLOCK_EVENT_TYPES`

The core block event types, in a fixed order; an event is `<prefix>:<type>` (for example `demo:ready`).

```ts
const BLOCK_EVENT_TYPES: readonly (keyof CoreEventDetails)[]
```

#### `HOOK_PHASES`

The lifecycle phases a hook can run in, in phase order.

```ts
const HOOK_PHASES: readonly ["beforeBlocks", "afterFirstSection", "lazy", "delayed"]
```

#### `HOST_CONTRACT_MINOR`

The contract minor this package speaks.

```ts
const HOST_CONTRACT_MINOR = 0
```

**Interfaces**

#### `FoliwakeHookContext`

What a lifecycle hook receives.

```ts
interface FoliwakeHookContext
```

| Member | Type | Description |
| --- | --- | --- |
| `phase` | `FoliwakeHookPhase` |  |
| `container` | `HTMLElement` |  |
| `page` | `FoliwakePageData` |  |
| `signal` | `AbortSignal` | Aborted on dispose: a hook stops its work. |

#### `FoliwakeHooks`

Lifecycle hooks (extension point; the full hooks contract comes later). In each phase the site's hook runs before the template's; a hook's promise is awaited before the next one, raced against the mount's signal (a slow hook never holds up dispose). A failing hook is reported (`onError` HOOK_FAILED) and the lifecycle goes on. No hook starts after dispose, but a hook already running is not stopped: cancellation is cooperative, so a hook checks `signal.aborted` after each await and cleans up what it started (the same element may already hold the next page's mount). 0.1 timing: `beforeBlocks` after the module loaded and passed the contract check, before `mountBlocks`; `afterFirstSection` right after `mountBlocks` returned (a body is one section in 0.1); `lazy` once `handle.ready` settled; `delayed` after `lazy`, on a later task.

```ts
interface FoliwakeHooks
```

| Member | Type | Description |
| --- | --- | --- |
| `site?` | `FoliwakePhaseHooks` |  |
| `template?` | `FoliwakePhaseHooks` |  |

#### `FoliwakeMount`

A running mount, returned by `mountFoliwakePage`.

```ts
interface FoliwakeMount<Ext extends object = Record<never, never>, Events extends CoreEventDetails = BlockEvents>
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly element` | `HTMLElement` | The element the page is mounted in. |
| `readonly page` | `FoliwakePageData` | The current page (the latest one passed to `update`). |
| `readonly status` | `FoliwakePageStatus \| 'idle' \| 'disposed'` | The last status reported; 'disposed' after dispose. |
| `update()` | `(next: FoliwakeMountCallbacks<Ext, Events> & { page?: FoliwakePageData; }) => void` | New callbacks or host (latest wins, no remount); a `page` with another identity remounts. |
| `dispose()` | `() => void` | Idempotent. Leaves the DOM as it is; no callback runs after it. |

#### `FoliwakeMountCallbacks`

What may change during a mount (`update()`); read at call time.

```ts
interface FoliwakeMountCallbacks<Ext extends object = Record<never, never>, Events extends CoreEventDetails = BlockEvents>
```

| Member | Type | Description |
| --- | --- | --- |
| `host?` | `HostInit<Ext> \| (() => HostInit<Ext>)` | The app's part of the block host (core members and its extension's); a function is called at every member read. |
| `onEvent?` | `(event: FoliwakeEvent<Events>) => void` | Every block event under the element (`<prefix>:<type>`) of the core types and `events`, as a typed `FoliwakeEvent`. |
| `events?` | `readonly BlockEventType<Events>[]` | Event types of `Events` delivered to `onEvent` besides the core `ready` and `error` (an extension's, the site's own). A change through `update()` (or a React prop) changes the subscription. |
| `requireBlocks?` | `boolean` | Without blocks the page is `error` instead of `static`. |
| `onStatus?` | `(status: FoliwakePageStatus, reports?: MountReport[]) => void` | Each status change; `reports` (one per block root) once the blocks settled. |
| `onError?` | `(error: FoliwakePageError) => void` | Why blocks are missing or failed (the page still shows its body). |
| `onMount?` | `(container: HTMLElement, handle: MountHandle) => void` | Imperative app logic on the mounted container (slides, focus). |
| `hooks?` | `FoliwakeHooks` | Lifecycle hooks by phase, site-level then template-level (FoliwakeHooks). |

#### `FoliwakeMountOptions`

Options of `mountFoliwakePage`: the page, how to treat the element's body, and the callbacks.

```ts
interface FoliwakeMountOptions<Ext extends object = Record<never, never>, Events extends CoreEventDetails = BlockEvents> extends FoliwakeMountCallbacks<Ext, Events>
```

| Member | Type | Description |
| --- | --- | --- |
| `page` | `FoliwakePageData` | The prepared page (from `preparePage` / `readPage` on the server). |
| `body?` | `'auto' \| 'insert' \| 'keep'` | The body in the element before blocks mount. `'auto'` (default): insert `page.html` when the element is empty or was mounted before (a remount starts pristine), keep server-rendered or framework-rendered HTML otherwise. `'insert'`: always insert. `'keep'`: never touch it (the caller restores it). |
| `stylesheets?` | `boolean` | Add `<link rel="stylesheet">` for the body's blocks to &lt;head&gt;, owned by the CSS count (default false). |
| `shell?` | `string` | `host.shell` when the app's host names none (default 'web'). |
| `blocks?` | `() => Promise<BlocksModule>` | Build-time mode (later): the blocks module from the app's bundle instead of the code release. |
| `signal?` | `AbortSignal` | Aborting it disposes the mount. |
| `nonce?` | `string` | The document's CSP nonce (CSP strategy `nonce`): set on the import map this mount adds (ensureImportMap). |

#### `FoliwakePageError`

What `onError` receives. Codes: `NO_BLOCKS_ENTRY`, `BLOCKS_CONTRACT_UNSUPPORTED`, `BLOCKS_MODULE_FAILED`, `BLOCKS_MOUNT_FAILED`, `BLOCKS_READY_FAILED`, `EVENT_PREFIX_MISMATCH`, `HOOK_FAILED`.

```ts
interface FoliwakePageError
```

| Member | Type | Description |
| --- | --- | --- |
| `code` | `string` |  |
| `message` | `string` |  |

**Types**

#### `CreatedHost`

The host `createHost` returns: the core, and the extension's members as optional ones (the app may give any of them or none, and may stop giving one; a block checks `has(name)` first).

```ts
type CreatedHost<Ext extends object = Record<never, never>> = BlockHost<Partial<Ext>>
```

#### `FoliwakeEventHandlers`

One optional handler per event type of `Events` (an event map with the core types), each receiving the typed event.

```ts
type FoliwakeEventHandlers<Events extends CoreEventDetails = BlockEvents> = {
    [T in BlockEventType<Events>]?: (event: FoliwakeEvent<Events, T>) => void;
}
```

#### `FoliwakeHook`

A lifecycle hook; a returned promise is awaited (raced against `signal`).

```ts
type FoliwakeHook = (context: FoliwakeHookContext) => void | Promise<void>
```

#### `FoliwakeHookPhase`

One of `HOOK_PHASES`.

```ts
type FoliwakeHookPhase = (typeof HOOK_PHASES)[number]
```

#### `FoliwakePageStatus`

Where a mount is: `mounting` (module loading), `ready` (every block mounted), `partial` (some blocks failed), `static` (the body is shown without blocks; `onError` says why), `error` (only with `requireBlocks`: no blocks, or every block failed).

```ts
type FoliwakePageStatus = 'mounting' | 'ready' | 'partial' | 'static' | 'error'
```

#### `FoliwakePhaseHooks`

Hooks of one level (site or template), by phase.

```ts
type FoliwakePhaseHooks = {
    [P in FoliwakeHookPhase]?: FoliwakeHook;
}
```

#### `HostInit`

The app's part of the host: the core members it may set, and the members of its extension (`Ext`).

```ts
type HostInit<Ext extends object = Record<never, never>> = Partial<Omit<HostCore, 'signal' | 'contract' | 'htmlContract' | 'channel' | 'has'>> & Partial<Ext>
```

**Also exported** (documented where they are defined)

- from `@foliwake/blocks-contract`: `BlockEventDetail`, `BlockEvents`, `BlockEventType`, `BlockHost`, `BlocksModule`, `ContractVersion`, `FoliwakeEvent`, `HostCore`, `MountHandle`, `MountReport`, `MountStatus`
- from `@foliwake/blocks-contract/import-map`: `pageImportMap`
- from `@foliwake/blocks-contract/page`: `ClientSettings`, `FoliwakePageData`

### `@foliwake/client/indexed-file`

**Functions and components**

#### `dataLinks()`

The data files linked inside a block, in document order.

```ts
function dataLinks(block: ParentNode): DataLink[]
```

| Parameter | Type | Description |
| --- | --- | --- |
| `block` | `ParentNode` | The block's root element. |

**Returns** `DataLink[]`

#### `openIndexedFile()`

Opens an indexed file (`.fwix`) by its URL with one request, the first 64 KiB, and checks its header, meta and index. Later calls read only the index pages and blocks they need, each with one bounded range request, or as one or two slices that every cache may keep where the server offers them.

```ts
function openIndexedFile<Value = IndexedValue>(url: string | URL, options?: OpenIndexedFileOptions): Promise<IndexedFile<Value>>
```

| Parameter | Type | Description |
| --- | --- | --- |
| `url` | `string \| URL` | Where the file is; resolved once, against the page. A redirect is followed here, and later calls read the address it led to. That address must keep answering the same file: a change is `FILE_CHANGED` when the server sends a strong `ETag` or the size differs, and can go unnoticed otherwise. |
| `options?` | `OpenIndexedFileOptions` | The signal of the opening, the tags the caller accepts, the cache's bounds, slices, whole-file mode. |

**Returns** `Promise<IndexedFile<Value>>`: The open file. It holds no connection and needs no closing.

**Classes**

#### `IndexedFileError`

Every refusal of the reader. An aborted call rejects with its signal's reason instead.

```ts
class IndexedFileError extends Error
new IndexedFileError(code: IndexedFileErrorCode, message: string, options?: {
        status?: number;
        cause?: unknown;
    })
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly code` | `IndexedFileErrorCode` | What went wrong, for code. |
| `readonly status` | `number \| null` | The HTTP status of a `HTTP` error; null when there was no answer, and for every other code. |

**Interfaces**

#### `Column`

```ts
interface Column
```

| Member | Type | Description |
| --- | --- | --- |
| `name` | `string` |  |
| `type` | `ColumnType` |  |

#### `DataLink`

A link to a data file.

```ts
interface DataLink
```

| Member | Type | Description |
| --- | --- | --- |
| `name` | `string \| null` | The file's own name (`stores.fwix`), the same in development and live; null on a page that does not say it. |
| `title` | `string` | The link's title, or ''. |
| `kind` | `string` | The file's kind (`indexed`, `text`, …). |
| `type` | `string` | The file's media type, or ''. |
| `url` | `string` | Where to load the file from, absolute. Its last part is a hash on a published page, not the name. |

#### `GeoPoint`

A geo key part: the point; strings are decimal text as stored in a row.

```ts
interface GeoPoint
```

| Member | Type | Description |
| --- | --- | --- |
| `lat` | `number \| string` |  |
| `lng` | `number \| string` |  |

#### `IndexedEntry`

A record as an iteration gives it.

```ts
interface IndexedEntry<Value>
```

| Member | Type | Description |
| --- | --- | --- |
| `encodedKey` | `Uint8Array` | The key as stored: `get` and `prefetch` take it as it is. |
| `value` | `Value` | The record's value. |

#### `IndexedFile`

An open indexed file. `Value` is the caller's assertion about its records, like a type cast: the reader checks a row against the columns the file itself states, never against `Value`.

```ts
interface IndexedFile<Value = IndexedValue>
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly meta` | `IndexedFileMeta` | What the file says about itself. |
| `readonly stats` | `IndexedFileStats` | What the file cost so far. |
| `get()` | `(key: LookupKey, options?: { signal?: AbortSignal; }) => Promise<Value \| null>` | The record with exactly this key, or null. |
| `scan()` | `(options?: ScanOptions) => Promise<IndexedPage<Value>>` | One page of the records from `from` to `to`, in key order. |
| `prefix()` | `(parts: KeyParts, options?: PrefixOptions) => Promise<IndexedPage<Value>>` | One page of the records whose key begins with these parts. Each part matches whole; `startsWith` matches a beginning. |
| `scanEach()` | `(options?: EachOptions<ScanOptions>) => AsyncGenerator<IndexedEntry<Value>, void, undefined>` | Every record of a `scan`, for `for await`. Reads nothing before the loop starts, and stops with it. |
| `prefixEach()` | `(parts: KeyParts, options?: EachOptions<PrefixOptions>) => AsyncGenerator<IndexedEntry<Value>, void, undefined>` | Every record of a `prefix`, for `for await`. Reads nothing before the loop starts, and stops with it. |
| `prefetch()` | `(target: readonly LookupKey[] \| { from?: KeyParts; to?: KeyParts; }, options?: { signal?: AbortSignal; }) => Promise<void>` | Reads blocks in the background, for calls that will follow: of these keys (at most 1,000), or the first ones of a range. Stays within `prefetchBudgetBytes`. A refused argument rejects; after that the promise always resolves, when the reads are over, also when one failed or the signal was aborted. |

#### `IndexedFileMeta`

What the file says about itself (checked, frozen).

```ts
interface IndexedFileMeta
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly tag` | `string` | The application's name for the content and its version. |
| `readonly key` | `readonly KeyComponent[]` | The key's parts, in order. |
| `readonly payload` | `PayloadKind` | What the records hold. |
| `readonly columns` | `readonly Column[] \| null` | The columns of a row; null for `bytes`. |
| `readonly primaryKey` | `readonly string[] \| null` | The columns that order the rows of a group; null for the other payloads. |
| `readonly records` | `number` | Records in the file. |
| `readonly bytes` | `number` | The file's size in bytes. |

#### `IndexedFileStats`

What the file cost so far, and how it is read.

```ts
interface IndexedFileStats
```

| Member | Type | Description |
| --- | --- | --- |
| `readonly requests` | `number` | HTTP requests made. A slice that the browser's own cache answers counts too. |
| `readonly bytes` | `number` | Body bytes received, from the network or from the browser's own cache. |
| `readonly cacheHits` | `number` | Blocks and index pages answered from memory. |
| `readonly aborted` | `number` | Requests aborted because nobody needed them any more. |
| `readonly transport` | `IndexedFileTransport` | How parts that are not in memory are read now. |
| `readonly fallback` | `IndexedFileFallback \| null` | Why the file went from slices to ranges, which it keeps until it is opened again; null while it did not. |

#### `OpenIndexedFileOptions`

Options of `openIndexedFile`.

```ts
interface OpenIndexedFileOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `signal?` | `AbortSignal` | Aborts the opening only. Later calls take their own signal. |
| `accept?` | `readonly string[]` | The tags the caller understands; a file with another tag is `INCOMPATIBLE_TAG`. Default: any tag. |
| `cacheBlocks?` | `number` | The most blocks and index pages kept in memory. Default 256. |
| `cacheBytes?` | `number` | The most memory they may take, in bytes (estimated). Default 32 MiB. |
| `parallel?` | `number` | Background reads `prefetch` runs at once, 1 to 16. Default 4. |
| `prefetchBudgetBytes?` | `number` | The most bytes one `prefetch` call may request; the first read that does not fit ends it. Default 256 KiB. |
| `slices?` | `boolean` | Reads the file's public slices where the server offers them: fixed parts that the browser and every cache on the way may keep. A page (`scan`, `prefix`) reads up to its first record by ranges all the same. `false` always reads byte ranges, which no cache keeps. Default true. |
| `whole?` | `boolean` | Reads the whole file with one plain GET and answers every call from memory. Default false. |
| `maxWholeBytes?` | `number` | The largest file `whole` accepts. Default 8 MiB. A Foliwake site refuses a plain GET of a larger indexed file (`HTTP`, status 403), so raise it only for files served by something else. |

#### `PageOptions`

Options of every page.

```ts
interface PageOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `limit?` | `number` | The most rows of a page. Default 100. |
| `after?` | `string` | `next` of an earlier page of the same call: continue strictly behind it. |
| `budget?` | `ReadBudget` | What one page may read. |
| `signal?` | `AbortSignal` | Aborts the call. |

#### `PrefixOptions`

Options of `prefix`.

```ts
interface PrefixOptions extends PageOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `from?` | `KeyParts` | A lower bound, inclusive, for the parts that follow the prefix. Not together with `startsWith`. |
| `startsWith?` | `string` | Text that the next key part, a string, begins with. |

#### `ReadBudget`

What one page may read. A page passes it only as far as its first record needs.

```ts
interface ReadBudget
```

| Member | Type | Description |
| --- | --- | --- |
| `requests?` | `number` | Requests. Default 8. |
| `bytes?` | `number` | Bytes requested: of a slice, all of it. Default 1 MiB. |

#### `ScanOptions`

Options of `scan`.

```ts
interface ScanOptions extends PageOptions
```

| Member | Type | Description |
| --- | --- | --- |
| `from?` | `KeyParts` | Leading key parts of the first key, inclusive. Default: the start of the file. |
| `to?` | `KeyParts` | Leading key parts of the end, exclusive. Default: the end of the file. |

**Types**

#### `ColumnType`

```ts
type ColumnType = (typeof COLUMN_TYPES)[number]
```

#### `EachOptions`

Options of an iteration, made from those of a page: `limit` is the most records in all (default: no limit), and there is no `budget`, because the loop reads one block at a time as the caller asks for records.

```ts
type EachOptions<Options extends PageOptions> = Omit<Options, 'budget'>
```

#### `IndexedFileErrorCode`

Why a call failed: - `NOT_FWIX`: the bytes are not an indexed file; - `UNSUPPORTED_VERSION`: a version of the format this reader does not know; - `INCOMPATIBLE_TAG`: the file's tag is not in `accept`; - `DAMAGED`: the file breaks a rule of the format; - `FILE_CHANGED`: the URL now answers another file than the one that was opened; open it again; - `RANGE_NOT_SUPPORTED`: the server did not answer a byte range as asked (a `200`, a wrong `Content-Range`, a `Content-Encoding`, another number of bytes); - `TOO_LARGE`: the file is larger than `maxWholeBytes`; - `HTTP`: another status (`status` holds it), or no answer the page may read (`status` is null); - `INVALID_ARGUMENT`: an option, a key part or a cursor the file cannot take; refused before any request.

```ts
type IndexedFileErrorCode = 'NOT_FWIX' | 'UNSUPPORTED_VERSION' | 'INCOMPATIBLE_TAG' | 'DAMAGED' | 'FILE_CHANGED' | 'RANGE_NOT_SUPPORTED' | 'TOO_LARGE' | 'HTTP' | 'INVALID_ARGUMENT'
```

#### `IndexedFileFallback`

Why an open file went from slices to ranges: a slice answered with another status, with a `Content-Encoding` or with another length, or the bytes of the slices were damaged.

```ts
type IndexedFileFallback = 'status' | 'encoding' | 'length' | 'damaged'
```

#### `IndexedFileTransport`

How an open file reads its parts: from public slices, with byte ranges, or from memory when all of it is there.

```ts
type IndexedFileTransport = 'slices' | 'ranges' | 'memory'
```

#### `IndexedPage`

A part of a range, in key order. `rows` may be shorter than `limit`: `complete` says whether the range has no record behind this page. If it has, `next` is where the next page starts; it is opaque, only pass it as `after`.

```ts
type IndexedPage<Value> = {
    rows: Value[];
    complete: true;
    next: null;
} | {
    rows: Value[];
    complete: false;
    next: string;
}
```

#### `IndexedValue`

What a record holds, by the file's payload kind: a row (`row-json/1`), the rows of a group (`row-json-group/1`) or bytes (`bytes`).

```ts
type IndexedValue = Row | Row[] | Uint8Array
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

#### `KeyParts`

The values of a key's parts, in order: all of them for one record, the leading ones for a range.

```ts
type KeyParts = readonly KeyValue[]
```

#### `KeyValue`

```ts
type KeyValue = string | number | Uint8Array | GeoPoint
```

#### `LookupKey`

The key of one record: all its parts, or `encodedKey` of an iterated record.

```ts
type LookupKey = KeyParts | Uint8Array
```

#### `PayloadKind`

```ts
type PayloadKind = (typeof PAYLOAD_KINDS)[number]
```

#### `Row`

```ts
type Row = {
    [column: string]: JsonValue;
}
```

<!-- apistop -->

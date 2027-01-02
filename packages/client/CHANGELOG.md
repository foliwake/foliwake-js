# Changelog: @foliwake/client

The packages of this repository (`@foliwake/blocks-contract`, `@foliwake/block-kit`, `@foliwake/site-check`,
`@foliwake/client`, `@foliwake/server`, `@foliwake/react`, `@foliwake/next`, `create-foliwake`) share one version
and are released together; each changelog lists the changes of its own package. While the version is 0.x, a
minor release may break; breaking changes are marked **BREAKING**.

Entries are written from the changesets of each pull request (`.changeset/`, CONTRIBUTING.md), newest first.

## 0.35.0

### Patch Changes

- @foliwake/blocks-contract@0.35.0

## 0.34.0

### Minor Changes

- 178ad90: `@foliwake/client/indexed-file` reads the public slices of a large indexed file: fixed parts of 16 KiB that the
  browser and every cache on the way may keep, so a repeated lookup needs no request, also after a reload. It needs a
  server that offers slices; they are off there by default, and without the offer the reader uses byte ranges as before.
  Budgets and `parallel` keep their limits; a page of `scan` or `prefix` reads up to its first record by ranges. A slice
  that is refused or damaged is replaced by a range, and the file stays on ranges. New: the option `slices: false`, and
  `transport` and `fallback` in `file.stats`.

### Patch Changes

- @foliwake/blocks-contract@0.34.0

## 0.33.0

### Patch Changes

- @foliwake/blocks-contract@0.33.0

## 0.32.0

### Patch Changes

- @foliwake/blocks-contract@0.32.0

## 0.31.0

### Patch Changes

- @foliwake/blocks-contract@0.31.0

## 0.30.0

### Patch Changes

- @foliwake/blocks-contract@0.30.0

## 0.29.0

### Patch Changes

- @foliwake/blocks-contract@0.29.0

## 0.28.0

### Patch Changes

- @foliwake/blocks-contract@0.28.0

## 0.27.0

### Patch Changes

- @foliwake/blocks-contract@0.27.0

## 0.26.0

### Patch Changes

- @foliwake/blocks-contract@0.26.0

## 0.25.0

### Patch Changes

- @foliwake/blocks-contract@0.25.0

## 0.24.0

### Patch Changes

- @foliwake/blocks-contract@0.24.0

## 0.23.0

### Patch Changes

- @foliwake/blocks-contract@0.23.0

## 0.22.0

### Patch Changes

- @foliwake/blocks-contract@0.22.0

## 0.21.0

### Patch Changes

- @foliwake/blocks-contract@0.21.0

## 0.20.0

### Patch Changes

- @foliwake/blocks-contract@0.20.0

## 0.19.0

### Patch Changes

- @foliwake/blocks-contract@0.19.0

## 0.18.0

### Patch Changes

- 65c77ab: Copies from the engine updated to foliwake/foliwake a2a141ca.
  
  - `@foliwake/core-contract` gains every API the engine added since the last copy: the storage-management procedures
    and their operation kinds, the Pages answers' `dataUpdated` filter and `dataKnown` / `dataUpdated` fields
    (structured content), the code-deploy gate `data` (an automatic release is held when a migration read collection
    data again) and the new error codes.
  - `@foliwake/site-check`: the structured-content checks gain file fields, refs shown in a display and picture kinds.
  - `@foliwake/client`: the indexed-file reader records its new source commit; its files are unchanged.
- @foliwake/blocks-contract@0.18.0

## 0.17.0

### Patch Changes

- @foliwake/blocks-contract@0.17.0

## 0.16.0

### Minor Changes

- c1fefdb: New entry `@foliwake/client/indexed-file`: reads records of a Foliwake indexed file (`.fwix`) in the browser with HTTP
  range requests. `openIndexedFile(url)` opens a file with one 64 KiB request; `get`, the pages of `scan` and `prefix`,
  the iterations `scanEach` and `prefixEach`, and `prefetch` read only the blocks they need, with cursors, read budgets,
  a bounded cache and cancellation. A file that changes behind its address is refused when its size or its
  strong `ETag` shows it; otherwise use an address that never changes its file. `dataLinks(block)` lists the data files a
  block links.

### Patch Changes

- @foliwake/blocks-contract@0.16.0

## 0.15.0

### Patch Changes

- @foliwake/blocks-contract@0.15.0

## 0.14.1

### Patch Changes

- @foliwake/blocks-contract@0.14.1

## 0.14.0

### Patch Changes

- @foliwake/blocks-contract@0.14.0

## 0.13.0

### Patch Changes

- @foliwake/blocks-contract@0.13.0

## 0.12.1

### Patch Changes

- @foliwake/blocks-contract@0.12.1

## 0.12.0

### Patch Changes

- @foliwake/blocks-contract@0.12.0

## 0.11.1

### Patch Changes

- @foliwake/blocks-contract@0.11.1

## 0.11.0

### Patch Changes

- @foliwake/blocks-contract@0.11.0

## 0.10.2

### Patch Changes

- 964b5e5: Links point to the public documentation on foliwake.org (`docs.foliwake.org`, `sdk.foliwake.org`); the config
  schemas' `$id` is under `https://foliwake.org/schemas/`.
- Updated dependencies [964b5e5]
  - @foliwake/blocks-contract@0.10.2

## 0.10.1

### Patch Changes

- @foliwake/blocks-contract@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [339fb47]
  - @foliwake/blocks-contract@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [6dd1fd4]
  - @foliwake/blocks-contract@0.9.0

## 0.8.0

### Patch Changes

- @foliwake/blocks-contract@0.8.0

## 0.7.0

### Patch Changes

- @foliwake/blocks-contract@0.7.0

## 0.6.0

### Patch Changes

- @foliwake/blocks-contract@0.6.0

## 0.5.0

### Patch Changes

- fa06260: The `homepage` of every package is its page on the public SDK documentation site,
  `https://sdk.foliwake.dev/reference/packages/<name>`. No API change.
- Updated dependencies [fa06260]
  - @foliwake/blocks-contract@0.5.0

## 0.4.0

### Minor Changes

- 70af3e5: **BREAKING**: the old forms are removed; only the current ones remain.
  
  - The kit's only specifier is `@foliwake/block-kit`. The import map of a code release no longer maps
    `foliwake`; `LEGACY_KIT_SPECIFIER` and `KIT_SPECIFIERS` are removed from `@foliwake/blocks-contract/import-map`
    (use `KIT_SPECIFIER`). `@foliwake/site-check` refuses a bare `foliwake` import, preload hints follow only
    `@foliwake/block-kit`, and new projects map only `@foliwake/block-kit` (jsconfig, Storybook).
  - `@foliwake/block-kit/block-kit-1.js` (the kit of blocks contract 1) is removed, with its `exports` entry;
    `@foliwake/site-check` no longer treats `_foliwake/block-kit-1.js` as an engine file, and the Storybook
    starter no longer aliases relative `_foliwake/` imports.
  - An origin answer without `X-Code-Release` is an error (`FoliwakePageError` `invalid`), not a body shown
    without blocks. `codeRelease` of `PageEnvelope` and `FoliwakePageData` is `CodeReleaseId` (never null),
    and the client error code `NO_CODE_RELEASE` is removed.
  - A `foliwake.remote.json` with any `version` other than 2 is refused with one "unsupported version" error.
  
  Added (not breaking): `defineBlock(name, setup, { autoReady: false })` in `@foliwake/block-kit`. The kit then
  sends `ready` only when the block sends it (`ctx.emit('ready', …)`), so a setup that cannot run leaves the root
  without `ready`. The default (`autoReady: true`) is unchanged: after a setup that did not send `ready`, the kit
  sends it.

### Patch Changes

- 1cc3743: Documentation: the READMEs name the kit's specifier `@foliwake/block-kit` everywhere, link to sibling
  packages instead of guides that are not public, and say which features need the Foliwake CLI, which is not
  public yet. The `@foliwake/next` README shows how to write the cached read yourself. The starters' loader comment names HTML contract 2. No API change.
- Updated dependencies [1cc3743]
- Updated dependencies [70af3e5]
  - @foliwake/blocks-contract@0.4.0

## 0.3.0

### Minor Changes

- The kit's specifier is `@foliwake/block-kit`, the npm name of the kit (`KIT_SPECIFIER`); the import map of a code
  release maps it and, for one more minor version, the previous `foliwake` (`LEGACY_KIT_SPECIFIER`, deprecated) to
  the release's kit. `@foliwake/client` adds that map, `@foliwake/server` follows both specifiers in preload hints,
  `@foliwake/site-check` accepts both in the reference scan, and the starters of `create-foliwake` import
  `@foliwake/block-kit`.
  
  A block may declare the major of the blocks contract it speaks: `BlockInit` has an optional `contract`, the block
  kit's `defineBlock` sets `init.contract = 2`, and the starters' loader refuses another major
  (`LOADER_BLOCK_CONTRACT`); a block that declares none is accepted. The loader always passes `host` (required in
  the contract's `BlockInit`); the kit's init takes `host?` with the browser's fallbacks.
  
  The kit's types of `ctx.mount` are `ViewAdapter`, `ViewHandle` and `ViewOptions`, so the contract's `MountHandle`
  is re-exported under its own name. Reserved (not implemented): `shell: 'web-component'` (`KnownShell`), the
  context key `'foliwake:host'`, and the loader's attributes as values (`@foliwake/blocks-contract/reserved`:
  `BLOCK_ATTRIBUTES`, `KNOWN_SHELLS`, `HOST_CONTEXT_KEY`).
- b0c16ac: First release on npm, together with the new `@foliwake/site-check` and `create-foliwake` (one shared
  version). The changes since the first 0.1.0 tarballs:
  
  First release. The package did not exist when the first 0.1.0 tarballs were packed; it was split out of
  `@foliwake/react` afterwards (its in-repository 0.1.0 was never published).
  
  - The framework-free browser client: `mountFoliwakePage` (body, host, block events, abort guards, block CSS,
    `update()`/`dispose()`), `createHost`, `subscribeBlockEvents`, `listenBlockEvents`, `cssMounts`, hooks.
    No framework dependency; `@foliwake/react` is a thin wrapper of it.
  - Block events are delivered only when the app lists them: the core events `ready` and `error` always, any
    other type (such as `answer` from the assessment extension) only when named in `events`.
    `BLOCK_EVENT_TYPES` is `['ready', 'error']`. Changing `events` through `update()` re-subscribes.
  - `createHost` reads extension members at call time (never after dispose) and returns `CreatedHost<Ext>`
    (extension members optional); `host.react` is forwarded when the app gives it.
  - The mount inserts the page's scoped import map (module `foliwake`); option `nonce` for a CSP nonce.
  - Built without source maps.

### Patch Changes

- b0c16ac: Comments in the published modules cite public contracts only (no references to private planning documents).
- Updated dependencies
- Updated dependencies [b0c16ac]
- Updated dependencies [b0c16ac]
  - @foliwake/blocks-contract@0.3.0

## 0.2.0 and earlier (never published on npm)

0.1.0 was packed for review only (GitHub Packages setup); 0.2.0 was prepared but not published. The first
release on npm lists the changes since the first 0.1.0 tarballs (2026-11-11).

# Changelog: @foliwake/site-check

`@foliwake/site-check` shares one version with the other packages of this repository and is released together
with them. While the version is 0.x, a minor release may break; breaking changes are marked **BREAKING**.

Entries are written from the changesets of each pull request (`.changeset/`, CONTRIBUTING.md), newest first.

## 0.35.0

### Minor Changes

- 2daa952: The check of site code knows two new settings of `collections/<name>.json`, as the Foliwake engine does:
  
  - `from.documents`: the records of a collection are Markdown documents, one folder for each record and one file for each
    language.
  - An output with `"format": "lookup"`: the public part of a collection, which the site answers as JSON for an app.
  
  A Foliwake server that is older refuses code with either of them. `@foliwake/core-contract` has the collections of
  previews and publications, and the withdrawal of a version. The `foliwake` command of npm has no options for them yet:
  use the command of the engine, for example `foliwake docker exec <name> -- publish --collection <collection>`.

### Patch Changes

- @foliwake/blocks-contract@0.35.0

## 0.34.0

### Patch Changes

- @foliwake/blocks-contract@0.34.0

## 0.33.0

### Minor Changes

- 4323a51: `site.yaml`: `languages` with `folders` or `endings` is accepted and checked by the engine's own code: the paths, the
  language tags from their ISO lists, the tag that is named twice, and `default`. Before, the check refused `languages`
  as an unknown key. `parseSiteConfig` returns the settings as `languages`; the field is absent without the key.
  
  `robots.txt` at the root of the site code is a file of the code release (`CODE_ROOT_FILES`): it is listed among the
  captured files, and one that is longer than 512,000 bytes or no UTF-8 text is refused (`ROBOTS_FILE_INVALID`). Before,
  the file was not read at all.
  
  Both are the rules of the engine from 1 January 2027 on. Update every server that publishes the site first: an older
  engine refuses `languages` in `site.yaml`, and leaves `robots.txt` out of the code release without a word.

### Patch Changes

- @foliwake/blocks-contract@0.33.0

## 0.32.0

### Minor Changes

- 40e1b11: `query.yaml`: an index can list `image.srcset`, the sizes of a page's picture as the text of a `srcset` attribute. Any
  other name with a dot but `image.src` is still refused, and the message names what is allowed.
  Update every server that publishes the site first. An older engine refuses a code release with `image.srcset`. With such
  a release live it can neither publish nor preview the site, so make a release live without it before you go back to an
  older engine.
- 6fdd000: `site.yaml`: `sitemap: true` and `sitemap: { target: /<path>.xml }` are accepted and checked by the engine's rules.
  Before, the check refused `sitemap` as an unknown key. `parseSiteConfig` returns the target as `sitemap`; the field is
  absent when the file does not have the key.
  
  **BREAKING** `query.yaml`: `sitemap` is refused (`QUERY_CONFIG_INVALID`) with the text of the engine, which says what
  to write in `site.yaml` instead. `parseQueryConfig` returns no `sitemap` any more, and `QueryConfig` has no such field.
  
  This follows the engine from 1 January 2027 on, where the sitemap is a setting of the site code. Update every server
  that publishes the site first: an older engine uses only the line in `query.yaml` and refuses `sitemap` in `site.yaml`.
  For a site that stays on an older server, keep `@foliwake/site-check@0.31.0`.

### Patch Changes

- @foliwake/blocks-contract@0.32.0

## 0.31.0

### Minor Changes

- 2e79f36: `query.yaml`: an index can list `image.src`, the address of a page's picture, and up to 20 properties (10 before). Any
  other name with a dot is refused, and the message names what is allowed.
  Update every server that publishes the site first. An older engine refuses a code release with `image.src`, and one with
  an index of 11 to 20 properties. With such a release live it can neither publish nor preview the site, so make a release
  live that has neither before you go back to an older engine.
- 8636d75: **BREAKING** for code that builds a `SiteConfig` itself: it now has the required field `pageImage`. Add
  `pageImage: null` to keep what you had.
  
  `site.yaml`: `pageImage: first` is accepted. A page that names no `image` then has the first picture of its body as its
  page image, in link previews and in indexes with `image.src`. Any other value is refused, and the message names what is
  allowed. `parseSiteConfig` returns the setting as `pageImage`, `null` when the file does not have it.
  Update every server and Worker of the site first: an older engine refuses such a code release, and an older Worker
  answers `503` for live pages.
- 5cf7ba8: `site.yaml`: `redirects.from`, the tables of old and new addresses, is accepted and checked by the engine's rules.
  Before, the check refused `redirects` as an unknown key, although the engine takes it. `parseSiteConfig` returns the
  tables as `redirects`; the field is absent when the file does not have the key.
- 2e79f36: **BREAKING** for code that builds a `QueryConfig` itself: `sitemap` now has the required field `target`. Add
  `target: '/sitemap.xml'` to keep the address you had.
  
  `query.yaml`: `sitemap.target`, the path the sitemap is served at (such as `/news/sitemap.xml`), is accepted and checked
  by the engine's rules. Before, the check refused it as an unknown key, although the engine takes it. `parseQueryConfig`
  returns it as `sitemap.target`, `/sitemap.xml` when the file names none.

### Patch Changes

- @foliwake/blocks-contract@0.31.0

## 0.30.0

### Patch Changes

- @foliwake/blocks-contract@0.30.0

## 0.29.0

### Minor Changes

- 2f7570e: Videos (`.mp4`) in the media catalog, for a server whose engine knows them.
  
  - `foliwake asset add turn.mp4 --as video/turn` adds a video. Until now the command added every `.mp4` file as a
    download. The site has to allow videos (`files.allow`), after every Foliwake engine that writes it was updated: an
    older engine cannot read a media catalog that has a video, and that cannot be undone for the site.
  - **Scripts that add `.mp4` files as downloads need `--as-file` now.** Without it the file is refused on a site that
    does not allow videos, on an older server, and under a name that is a download already; the refusal says what helps.
    It never becomes a download by itself.
  - A video is checked on this computer before a byte is sent, by the headers of its parts, so a large file that was cut
    off is refused without being sent. `asset add` notes an index after the pictures, with the `ffmpeg` command that moves
    it, and pictures that are not H.264.
  - `asset ls --type video`, `show`, `fetch`, `push`, `status`, `export`, `import` and `release diff` know videos, and
    `foliwake dev --remote` passes them on with byte ranges.
  - Without `--as`, `asset add content/turn.mp4` uploads the file and writes a pointer for it, as for other data files. It
    was refused before.
  - `foliwake preview` and `foliwake asset push` send the `.mp4` files of `content/` to a site that takes videos:
    `preview` all of them, `push` the large ones, with a pointer for each. There a broken file, or one whose path a push
    cannot carry, stops the preview. On a site that does not take videos, and on an older server, they are left out as
    before, now with a line that names them; `asset push --json` has them as `leftOut`. So they are where the sign-in may
    not ask the files API which kinds the site takes; when the server cannot answer now, the command stops. A pointer
    (`<file>.mp4.ptr`) is never left out: a site that does not take videos refuses it.
  - The refusal of kinds of files that the site does not allow has one command to allow all of them, with the kinds the
    site allows already and the revision it was made for. Where your sign-in may not read the settings, it says what to
    look at and what to add, and has no command that replaces a setting.
  - `asset import --json` has the `code` of the server's refusal for an item that it refuses.
  - `@foliwake/site-check`: a `file` field of a model may name the kind `video`.
  - `@foliwake/core-contract`: `media.list` takes the kind `video`.
  - `create-foliwake`: the skill for coding agents names `.mp4` files.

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

### Minor Changes

- 2a64a0f: The site check reads `models/` and `collections/` (structured content) and refuses the models and collections the
  engine refuses, with the engine's codes (`COLLECTION_CONFIG_INVALID`, `COLLECTION_NOT_PUBLIC`), messages and JSON paths:
  each file on its own, then all of them together (a collection's model exists, its mapping names fields of the model,
  `ref` targets have a key and a display, outputs read public fields only). The checks are the engine's own code,
  copied from it. A name that is both a reference kind (`references/<name>.json`) and a collection
  (`collections/<name>.json`) is refused, as the engine does. The result of a check has the checked models and
  collections (`collections`); `@foliwake/site-check/collections` is a new entry. Deriving a collection from its table
  stays the engine's (`foliwake collection check`).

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

- fb45a71: `site.yaml` accepts the engine's head settings next to `head.fields`: `icon` (an `.svg` or `.png` file of the site
  code), `appleTouchIcon` (`.png`), `themeColor` (a hex colour, or `light` / `dark` colours), `siteName` and `image`
  (`.png`, `.jpg`, `.jpeg`), with the engine's rules. A named file the site code does not have is
  `SITE_CONFIG_INVALID`, as the engine refuses such a code release. `parseSiteConfig` returns them as `head`.
- @foliwake/blocks-contract@0.12.0

## 0.11.1

### Patch Changes

- 038e7ee: `site.yaml` accepts every key the engine accepts: `delivery` (`assetPrefix`, `csp`), `links.external`,
  `head.fields` and `chrome` (`header`, `footer`), besides `version`, `authoring` and `blocks`, with the engine's
  limits and rules. A site whose `site.yaml` names its header and footer pages no longer fails with
  `SITE_CONFIG_INVALID: unknown key "chrome"`. `parseSiteConfig` returns the new settings (`delivery`,
  `externalLinks`, `headFields`, `chrome`) and `DEFAULT_SITE_CONFIG`. `/editor` is a reserved prefix, as in the engine.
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

- 55ffb45: Site code may have an `editor/` folder: data that authoring tools read, such as a palette or block metadata. The
  code proxy (`codeRoute` / `codeHandler`) now serves its files like the other site code, and `site-check` counts it
  as site code. Pages never load it.
- @foliwake/blocks-contract@0.10.1

## 0.10.0

### Minor Changes

- 339fb47: A page's code release names its blocks module. `readEnvelope` reads `X-Foliwake-Blocks`
  (`entry="scripts/blocks.js", contract=2, prefix="demo"`) into `envelope.blocks`; with a version 3 config without
  `app.blocks`, `preparePage` mounts that entry with its contract and event prefix (`app.blocks` still wins, and a
  version 2 config is unchanged). Preload hints follow the page's entry. `FoliwakePageData.title` is the text of the
  body's first `<h1>`. `@foliwake/site-check` accepts and checks the optional `blocks` key of
  `components/components.json` with the engine's rule (an entry under scripts, components or _foliwake ending in .js
  that exists, a contract major, an event prefix).
- 0bb04d6: `site.yaml` may name the blocks module an embedding app loads: `blocks: { entry, contract, eventPrefix }`. A site
  whose `components/components.json` is generated from its block folders gets it in the generated descriptor (the
  engine sends it as `X-Foliwake-Blocks`); the entry must exist. With a hand-written descriptor the key belongs there,
  and naming it in both places is `SITE_CONFIG_INVALID`.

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
- b0c16ac: New package `create-foliwake`: `npm create foliwake@latest` (also `npx`, `pnpm`, `yarn` and `bun create`). The
  create command of the Foliwake CLI without its server step: the starters (inside the package), questions, flags
  and write guarantees, plus `--install` for Storybook's packages (the only network step). The planned project is
  checked with `@foliwake/site-check` before anything is written; its "Frontend checks" workflow runs
  `npx -y @foliwake/site-check@<version> . --format github`. React for the starters is vendored when the package is
  built. The project gets the types of `foliwake` for editors (`.foliwake/types/foliwake.d.ts`, from
  `@foliwake/block-kit`) and the JSON Schema of block definitions, both git-ignored. `createProject()` and
  `create-foliwake/starters` for the Foliwake CLI's `foliwake create`.
  `@foliwake/site-check`: license and notice files next to code (`scripts/vendor/react.LICENSE.txt`) are neither
  captured nor noted.
- b0c16ac: The CLI `foliwake-site-check` (`npx @foliwake/site-check [dir]`): text, `--json` (schema
  `foliwake-site-check/1`) or `--format github` (Actions annotations), `--strict`, `--quiet`; exit status 0 (no
  errors), 1 (errors; warnings too with `--strict`), 2 (usage).
- b0c16ac: New package. `@foliwake/site-check/formats/*`: the rules of the files a site's code repository holds, moved out
  of the Foliwake engine with the same behaviour, as modules without Node imports (the platform's origin and edge
  Worker import them): constants, code file types, the layout of site code (`CODE_ROOTS`, `CODE_ROOT_FILES`,
  `isCapturedInput`, `REQUIRED_FILES`, `GENERATED_FILES`, `ENGINE_RELEASE_FILES`, `CODE_LIMITS`), the strict YAML
  reader, `site.yaml`, `query.yaml` (`foliwake-query/1`), `access.yaml`, page templates (`foliwake-templates/1`),
  the component descriptor, the diagnostic form (with a third severity, `info`) and `jsonPointerPosition`.
  `parseSiteConfig`, `parseQueryConfig` and `parseAccessConfig` report problems as `{ line, column, field, message }`.
- b0c16ac: The checks of site code: block definitions (`blocks/pack`, `blocks/authoring-keys`, `blocks/extras`,
  `blocks/editor-config`), the JSON Schema of a block definition (`blocks/schema`), block example files
  (`blocks/examples`), reference tables (`references/tables`), link URLs (`urls`), the site code reader
  (`site-code`), the descriptor check and the reference scan of scripts and stylesheets. `checkCodeRelease(files)`
  and `checkSiteCode(dir)` return one sorted list of diagnostics with the captured and ignored files. New codes:
  `CODE_FILE_REQUIRED`, `CODE_FILE_GENERATED`, `CODE_REFERENCE_NOT_RELATIVE`, `CODE_REFERENCE_OUTSIDE`,
  `CODE_REFERENCE_MISSING`, `CODE_PATH_IGNORED` (info), `CODE_FOLDER_NAME_INVALID`, `CODE_FILE_TOO_LARGE` and
  `CODE_RELEASE_TOO_LARGE` (warnings for now: 2 MiB per file, 30 MiB and 2000 files per release),
  `QUERY_CONFIG_INVALID` and `ACCESS_CONFIG_INVALID` with a line, column and field.

### Patch Changes

- Updated dependencies
- Updated dependencies [b0c16ac]
- Updated dependencies [b0c16ac]
  - @foliwake/blocks-contract@0.3.0

## 0.2.0 and earlier (never published on npm)

The package did not exist yet; it is first released with the shared version after 0.2.0.

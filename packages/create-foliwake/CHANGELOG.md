# Changelog: create-foliwake

`create-foliwake` shares one version with the `@foliwake/*` packages of this repository and is released together
with them. While the version is 0.x, a minor release may break; breaking changes are marked **BREAKING**.

Entries are written from the changesets of each pull request (`.changeset/`, CONTRIBUTING.md), newest first.

## 0.35.0

### Minor Changes

- 6ef5e85: `foliwake asset`: an `.svg` file is a picture of the media catalog, as with a Foliwake engine that knows SVG pictures.
  `add`, `push --images`, `drafts`, `send`, `review`, `export` and `import` take it; `dev --remote` shows it. Until now it
  became a download, or was passed over; `--as-file` still makes a download.
  
  - `foliwake asset add <folder>` adds every picture of a folder, named by its path: below `content/`, or with `--as` for
    where the names begin.
  - An SVG is checked on this computer first. One with a script, an animation or the address of another file is refused
    with the line.
  - Several files are looked at before the first is sent: the check of an SVG and of a video, empty and unreadable files,
    names the catalog does not take, and two names of one item. Each problem is named. `asset add` then sends nothing,
    where the other files went on before. `push --images` still sends the others.
  - `asset import` imports nothing when a file of the folder is missing, another one, or refused by such a check, which
    now looks at videos too. Before, the other items were imported. Take an item out of `_media.json` to go on without it.
  - A server that is older than SVG pictures is named as such. Nothing becomes a download by itself.
  - `asset export` and `import` of earlier versions stop at a catalog with an SVG picture (`no usable "kind"`): update
    the command, and every Foliwake engine of the site, before the first one.
  - An `import` of some hundred files no longer ends at the server's limit of requests (`RATE_LIMITED`): while one upload
    waits for it, the others of the command wait too.
  - create-foliwake: the agent skill says how a page shows an SVG.
  - `@foliwake/cli` now depends on `saxes` (ISC), the XML parser of the engine's check.

### Patch Changes

- Updated dependencies [2daa952]
  - @foliwake/site-check@0.35.0
  - @foliwake/core-contract@0.35.0
  - @foliwake/block-kit@0.35.0

## 0.34.0

### Patch Changes

- c3c9c5b: The first steps ask less and end with one next step.
  
  - `docker install` asks in a terminal for the e-mail address only, shows what it decided and asks once whether to
    change it. `--yes` skips that question. It ends with the command that fits the folder, for this server: `connect` in
    a project that is not connected. Addresses in the summary are shown without credentials and query.
  - `create` and `connect` offer the servers that run in Docker on this computer by their names, and only servers that
    answer as Foliwake. Enter still takes your default server; a server of this computer is chosen in advance only when
    you have used none. Without any, `create` has chosen "Not now" in advance; it no longer suggests
    `http://localhost:8080`.
  - `connect` and `site create` end with `foliwake preview` and a link to the guide for GitHub and CI keys. With a
    repository they still print its steps, with the values of the site; a server on localhost gets the link only,
    because GitHub cannot reach it. When a site has the folder's id already, `connect` no longer suggests to create it.
  - In a terminal, printed commands start with `npx foliwake` when npx runs the tool (also `pnpm dlx`, `bunx` and
    `yarn dlx`) or it is a dependency of the present project. Logs and `--json` keep `foliwake`. `create-foliwake`
    names `npx foliwake` in its next steps.
  - `docker remove`: a wrong name at the question about the data changes nothing (exit 130). Before, it removed the
    instance and kept the data.
- Updated dependencies [3610063]
  - @foliwake/core-contract@0.34.0
  - @foliwake/block-kit@0.34.0
  - @foliwake/site-check@0.34.0

## 0.33.0

### Patch Changes

- Updated dependencies [4323a51]
- Updated dependencies [4323a51]
  - @foliwake/core-contract@0.33.0
  - @foliwake/site-check@0.33.0
  - @foliwake/block-kit@0.33.0

## 0.32.0

### Patch Changes

- Updated dependencies [7992510]
- Updated dependencies [40e1b11]
- Updated dependencies [4df2fe4]
- Updated dependencies [a318c59]
- Updated dependencies [6fdd000]
  - @foliwake/core-contract@0.32.0
  - @foliwake/site-check@0.32.0
  - @foliwake/block-kit@0.32.0

## 0.31.0

### Patch Changes

- 23508ca: The agent skill in new projects explains the warning `MARKDOWN_BLOCK_AS_TEXT`: a block that is shown as plain text.
- Updated dependencies [a63fca6]
- Updated dependencies [2e79f36]
- Updated dependencies [8636d75]
- Updated dependencies [5cf7ba8]
- Updated dependencies [2e79f36]
  - @foliwake/core-contract@0.31.0
  - @foliwake/site-check@0.31.0
  - @foliwake/block-kit@0.31.0

## 0.30.0

### Patch Changes

- Updated dependencies [a65c933]
- Updated dependencies [676ee0d]
  - @foliwake/core-contract@0.30.0
  - @foliwake/block-kit@0.30.0
  - @foliwake/site-check@0.30.0

## 0.29.0

### Patch Changes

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
- Updated dependencies [2f7570e]
  - @foliwake/core-contract@0.29.0
  - @foliwake/site-check@0.29.0
  - @foliwake/block-kit@0.29.0

## 0.28.0

### Patch Changes

- @foliwake/block-kit@0.28.0
  - @foliwake/core-contract@0.28.0
  - @foliwake/site-check@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [17904c7]
- Updated dependencies [412520d]
  - @foliwake/core-contract@0.27.0
  - @foliwake/block-kit@0.27.0
  - @foliwake/site-check@0.27.0

## 0.26.0

### Patch Changes

- Updated dependencies [e4c09dc]
  - @foliwake/core-contract@0.26.0
  - @foliwake/block-kit@0.26.0
  - @foliwake/site-check@0.26.0

## 0.25.0

### Patch Changes

- @foliwake/block-kit@0.25.0
  - @foliwake/core-contract@0.25.0
  - @foliwake/site-check@0.25.0

## 0.24.0

### Patch Changes

- @foliwake/block-kit@0.24.0
  - @foliwake/core-contract@0.24.0
  - @foliwake/site-check@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [ccdd78b]
  - @foliwake/core-contract@0.23.0
  - @foliwake/block-kit@0.23.0
  - @foliwake/site-check@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [d2eedcd]
  - @foliwake/core-contract@0.22.0
  - @foliwake/block-kit@0.22.0
  - @foliwake/site-check@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [f5f0b56]
- Updated dependencies [9d4c902]
  - @foliwake/core-contract@0.21.0
  - @foliwake/block-kit@0.21.0
  - @foliwake/site-check@0.21.0

## 0.20.0

### Patch Changes

- @foliwake/block-kit@0.20.0
  - @foliwake/core-contract@0.20.0
  - @foliwake/site-check@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies [9716cb4]
  - @foliwake/block-kit@0.19.0
  - @foliwake/core-contract@0.19.0
  - @foliwake/site-check@0.19.0

## 0.18.0

### Minor Changes

- 1cf225c: The site setting `collections` (structured content) is accepted.
  
  - `create-foliwake --template <demo>` takes a demo whose `foliwake.config.json` has `"collections": {}` and copies the
    setting into the new project. The demo's `models/` and `collections/` are copied and checked as code. Any other
    value of `collections` is refused, as the engine refuses it.
  - `foliwake connect --create` and `foliwake site create` put `collections` on the new site. It is one opt-in: a value
    other than `{}` is named before anything is created, and `--skip-settings` leaves it out whole, never as `{}`.
  - They also stop before creation when a collection of the code reads `content/` under another source id than
    `content`, the id of a new site's source, and say how to align the ids. The settings are checked before anything
    is written: before the Git bundle of the code, and in a terminal before a server is asked or signed in to.
  - `foliwake preview` sends the tables of collections inline, whatever their size, and `.jsonl` tables too: the
    `.csv`, `.json` and `.jsonl` files that `collections/` names for the site's source of `content/` never go by
    pointer. A pointer in place of a table is refused, as the engine refuses it.

### Patch Changes

- Updated dependencies [65c77ab]
- Updated dependencies [2a64a0f]
  - @foliwake/core-contract@0.18.0
  - @foliwake/site-check@0.18.0
  - @foliwake/block-kit@0.18.0

## 0.17.0

### Minor Changes

- eb4827e: Every new project, from a built-in template or a showroom demo, gets the Foliwake skill for coding agents: the
  engine's `foliwake-authoring` skill in `.agents/skills/foliwake-authoring/` and an `AGENTS.md` that tells agents to
  read it before they write pages or blocks. A demo that has its own `AGENTS.md` keeps it, with one section added.
  `foliwake create` gets the same files.

### Patch Changes

- cb732df: `--template <demo>` takes a demo whose `foliwake.config.json` has an ignore rule, `{ "match": "showroom.md",
  "ignore": true }`, when the demo's `template.json` leaves that file out. The new project does not get the rule, since
  it does not get the file. An ignore rule for a file that is kept, a pattern, or any other key is still refused.
- @foliwake/block-kit@0.17.0
  - @foliwake/core-contract@0.17.0
  - @foliwake/site-check@0.17.0

## 0.16.0

### Minor Changes

- 740208d: Start from a demo with one command: `npx foliwake create my-australia --template australia`, or
  `npm create foliwake@latest my-australia -- --template australia`. `--template` takes the name of a demo of the
  Foliwake showroom besides `minimal` and `examples`. The demo is downloaded from GitHub with Node alone, checked, named
  after your folder and committed as the first commit. The built-in templates still need no network. In the API of
  `create-foliwake`, `template` of a request is now any string, and a result has `demo`.

### Patch Changes

- @foliwake/block-kit@0.16.0
  - @foliwake/core-contract@0.16.0
  - @foliwake/site-check@0.16.0

## 0.15.0

### Patch Changes

- @foliwake/block-kit@0.15.0
  - @foliwake/core-contract@0.15.0
  - @foliwake/site-check@0.15.0

## 0.14.1

### Patch Changes

- @foliwake/block-kit@0.14.1
  - @foliwake/core-contract@0.14.1
  - @foliwake/site-check@0.14.1

## 0.14.0

### Patch Changes

- b6ee27d: `SOURCE_NOT_SYNCED` (for example `foliwake page check` on a new site, before anything was previewed) now says what
  to run next: `foliwake preview` sends a project folder's pages to the server and checks them (`page check` then
  checks what was sent), `foliwake dev` checks them on this computer, and other sources are read with
  `foliwake source sync`. The site README of create-foliwake says the same for `page check` in a linked folder.
- 148ad76: The sample page (`content/index.md`, both templates) no longer tells you to run `foliwake blocks new callout`:
  the `foliwake` npm CLI has no `blocks` command, so the step failed with "command blocks:new:callout not found".
  It now says to copy `components/note/` to `components/callout/`, rename its files and change `note` to `callout`
  inside them. The site README says that `foliwake blocks new` belongs to the engine's own CLI (an engine checkout).
- @foliwake/block-kit@0.14.0
  - @foliwake/core-contract@0.14.0
  - @foliwake/site-check@0.14.0

## 0.13.0

### Patch Changes

- 6a3d8a2: `@foliwake/core-contract` exports the rule of a new site's ID, generated from the engine's contract
  (`rules.json`): `CREATED_SITE_ID`, `CREATED_SITE_ID_MAX`, `CREATED_SITE_ID_RULE` and `createdSiteIdProblem(id)`.
  The contract is synced from the current engine, so it also lists the procedures and error codes the engine has
  added since the last sync (`authors.*`, `pages.tree|list|search`, `sites.access`, `sources.enable|disable`, …);
  the API version stays 1.
  
  `create-foliwake` and `foliwake create | connect | site create` check a new site's ID with that rule instead of a
  copy of their own, and say it in the server's words: "Up to 12 characters: lowercase letters, digits and single
  hyphens; starts with a letter, ends with a letter or digit." The checks themselves are unchanged.
- Updated dependencies [6a3d8a2]
  - @foliwake/core-contract@0.13.0
  - @foliwake/block-kit@0.13.0
  - @foliwake/site-check@0.13.0

## 0.12.1

### Patch Changes

- 835fd54: `foliwake create` checks the site id before anything is written. A site that a server creates needs an id of at
  most 12 lowercase letters, digits and single inner hyphens, starting with a letter. When the folder name does not
  fit, the folder keeps its name and create suggests an id cut at a hyphen (`foli-test1-site` → `foli-test1`): in a
  terminal it asks you to confirm it or type another; without a terminal it stops before writing any file and names
  the `--site <id>` to pass. `foliwake connect` → "Create a new site" asks for a valid id the same way, and
  `connect --create` and `site create` refuse an invalid id before signing in, with a suggestion. Client and server
  use the same rule.
  
  The "Next:" steps that create prints, and the generated README, now say `npm i -g foliwake` and
  `foliwake dev --watch` (the local preview runs the engine in Docker) instead of `npm i -g @foliwake/cli` and an
  engine CLI that is "not public yet". When a folder has no Git commit yet, `connect` says plainly what to run so a
  new site gets its code.
- @foliwake/block-kit@0.12.1
  - @foliwake/site-check@0.12.1

## 0.12.0

### Patch Changes

- Updated dependencies [fb45a71]
  - @foliwake/site-check@0.12.0
  - @foliwake/block-kit@0.12.0

## 0.11.1

### Patch Changes

- Updated dependencies [038e7ee]
  - @foliwake/site-check@0.11.1
  - @foliwake/block-kit@0.11.1

## 0.11.0

### Patch Changes

- 3434ce0: README: the Foliwake CLI is open; link its install steps instead of saying it is not public yet.
- @foliwake/block-kit@0.11.0
  - @foliwake/site-check@0.11.0

## 0.10.2

### Patch Changes

- 964b5e5: Links point to the public documentation on foliwake.org (`docs.foliwake.org`, `sdk.foliwake.org`); the config
  schemas' `$id` is under `https://foliwake.org/schemas/`.
- Updated dependencies [964b5e5]
  - @foliwake/block-kit@0.10.2
  - @foliwake/site-check@0.10.2

## 0.10.1

### Patch Changes

- e448fbb: The starter blocks' stylesheets (`note`, `quiz`, `steps`) give every site variable a fallback, so the blocks keep
  their styles inside an app that embeds the page: an app loads `components/<name>/<name>.css` but not the site's
  `styles/styles.css` where `--color-accent` and the other variables are defined, and a `var()` without a fallback
  dropped its declaration (the note's border was missing in a Next app). The docs say why, and troubleshooting
  covers it and an app's unlayered reset that wins over `@layer blocks`.
- Updated dependencies [55ffb45]
  - @foliwake/site-check@0.10.1
  - @foliwake/block-kit@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [339fb47]
- Updated dependencies [0bb04d6]
  - @foliwake/site-check@0.10.0
  - @foliwake/block-kit@0.10.0

## 0.9.0

### Minor Changes

- 5a7ffdf: A new project's `foliwake.config.json` is a minimal project file: the site id, `code.root` and the local `content/`
  source, without `storage`, `stateDir` or hosts (the engine defaults them for a local project). It names no
  address and no credential, so `foliwake config trust` is not needed for it.
  
  The starter's `site.yaml` no longer sets `authoring: blocks-v3` as the site's default dialect: a site with a Drupal
  or Google Docs source refuses that default (their pages cannot be written in blocks-v3), so every code preparation
  failed once such a source was added. The starter's pages name `authoring: blocks-v3` in their front matter instead.
  
  README: branch preview addresses with `--<org>` (`<branch>--<site>--<org>.<branch host domain>`), the open
  `@foliwake/cli` for the server commands (the local preview still needs the engine), `account keys create` with its
  required `--label`, and the repository step as `foliwake connect` / `site create --repository` (a public
  repository needs no code token).

### Patch Changes

- @foliwake/block-kit@0.9.0
  - @foliwake/site-check@0.9.0

## 0.8.0

### Minor Changes

- 7e70573: The starter's GitHub workflows deploy with the open CLI instead of an SSH forced command: production runs
  `npx @foliwake/cli@<version> code deploy`, branch previews `branch update` / `branch delete`, with the repository
  variable `FOLIWAKE_SERVER` and the secret `FOLIWAKE_TOKEN` (a CI key from `foliwake account keys create --site`).
  The CLI version is pinned exactly in the new project's `package.json` field `"foliwake": { "cli": "<version>" }`
  (create's own release); the workflows read it and refuse anything but an exact version. It is not a
  `devDependency`, so `npm install` never puts a `foliwake` into `node_modules/.bin` that would shadow the developer's
  own CLI in `npm run dev`, `check:pages` or `stories` (install a CLI globally: `npm i -g @foliwake/cli`, or the
  engine CLI). The README shows a Renovate custom regex manager that bumps the field. The SSH secrets, the
  `foliwake-request` action and `foliwake-report.py` are gone, and so is the rollback workflow (a CI key cannot roll
  back; an admin does it in the Foliwake admin or with `foliwake release rollback`).

### Patch Changes

- @foliwake/block-kit@0.8.0
  - @foliwake/site-check@0.8.0

## 0.7.0

### Patch Changes

- 214dd98: The `foliwake.config.json` of a new project names its content folder as a `local-markdown` source, the engine's
  current format: the engine refuses the old `contentRoot` key, so `foliwake dev` and `page check` failed in a new
  project with `SITE_CONFIG_INVALID`.
- @foliwake/block-kit@0.7.0
  - @foliwake/site-check@0.7.0

## 0.6.0

### Patch Changes

- @foliwake/block-kit@0.6.0
  - @foliwake/site-check@0.6.0

## 0.5.0

### Patch Changes

- fa06260: The `homepage` of every package is its page on the public SDK documentation site,
  `https://sdk.foliwake.dev/reference/packages/<name>`. No API change.
- Updated dependencies [7a50995]
- Updated dependencies [fa06260]
- Updated dependencies [702085e]
- Updated dependencies [405f967]
  - @foliwake/block-kit@0.5.0
  - @foliwake/site-check@0.5.0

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
- Updated dependencies [2b0bb9f]
- Updated dependencies [1cc3743]
- Updated dependencies [70af3e5]
  - @foliwake/block-kit@0.4.0
  - @foliwake/site-check@0.4.0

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

### Patch Changes

- Updated dependencies [b0c16ac]
- Updated dependencies
- Updated dependencies [b0c16ac]
- Updated dependencies [b0c16ac]
- Updated dependencies [b0c16ac]
- Updated dependencies [b0c16ac]
  - @foliwake/block-kit@0.3.0
  - @foliwake/site-check@0.3.0

## 0.2.0 and earlier (never published on npm)

The package did not exist yet; it is first released with the shared version after 0.2.0.

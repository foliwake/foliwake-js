# @foliwake/cli

## 0.15.0

### Minor Changes

- 227c7bf: `foliwake preview` in a linked folder now sends data files and pointer files (file layer slice 4d,
  foliwake/foliwake#119): besides pages and images, `.geojson`, `.mp3`, `.csv`, `.json` and `.txt` files, companion
  records, narration sidecars, prepared companion files (`.shp.zip`) and `<file>.ptr` pointers. Data files over
  256 KiB, the files pointers name, and smaller data files when the push would exceed 500 KB of files or the
  server's 1 MB request limit are checked in one batch
  and uploaded through the server's files API first; the push (`sources.push`) payload carries their pointers, never
  the real file beside a pointer. Invalid pointers (`CONTENT_POINTER_INVALID`, `CONTENT_POINTER_MISMATCH`; they are
  written by the Foliwake engine CLI's `asset add`), paths the push cannot carry, a symbolic-link `content/` and
  pages or images too large for one push are refused before anything is uploaded. A pointer whose file is neither
  stored nor here, a kind the site refuses and a sign-in that may not write files stop the preview before the push;
  files uploaded until then stay stored. A server whose engine predates slice 4d is named with the engine it needs:
  either its first batch check finds no files API (nothing is uploaded or pushed), or it receives the push and
  refuses the data paths (the preview does not change). A folder of pages and images only is pushed as before.

### Patch Changes

- @foliwake/block-kit@0.15.0
  - @foliwake/blocks-contract@0.15.0
  - @foliwake/core-contract@0.15.0
  - create-foliwake@0.15.0
  - @foliwake/server@0.15.0
  - @foliwake/site-check@0.15.0

## 0.14.1

### Patch Changes

- 3f9258b: `foliwake source add` for Google Drive and Google Docs now names the service-account key `GOOGLE_SA_KEY` by
  default (before: `FOLIWAKE_GOOGLE_SA_KEY`). The engine reserves every `FOLIWAKE_` name for its own settings and
  refuses a source that names one (foliwake/foliwake#87), so the old default no longer loads on an updated server.
  Pass `--key <NAME>` to use another name. The `credential set` and `credential rm` examples use the new name.
  To move sources that name `FOLIWAKE_GOOGLE_SA_KEY` before the server update: `foliwake credential set
  GOOGLE_SA_KEY --from-file key.json`, point the sources at it, then `foliwake credential rm FOLIWAKE_GOOGLE_SA_KEY`.
- @foliwake/block-kit@0.14.1
  - @foliwake/blocks-contract@0.14.1
  - @foliwake/core-contract@0.14.1
  - create-foliwake@0.14.1
  - @foliwake/server@0.14.1
  - @foliwake/site-check@0.14.1

## 0.14.0

### Minor Changes

- ca07010: `foliwake release rollback` without a release is one step back: it undoes the latest change to live, as the
  dashboard's Undo does. The server picks the release that was live before the current one (`channels.rollbackChanges`
  with `before`), the command shows what changes (each page Changed, Back, Off or Moved, the shared header or footer,
  the code), then asks in a terminal; `--yes` acts without asking (required without a terminal), and `--json` without
  `--yes` prints the plan and changes nothing. A second step back after a rollback undoes that rollback. The rollback
  expects the live release the plan was read for, so it is refused when live changes in between. With a release
  (`release rollback sr_… --expect sr_…`) the command works as before.

### Patch Changes

- b6ee27d: `SOURCE_NOT_SYNCED` (for example `foliwake page check` on a new site, before anything was previewed) now says what
  to run next: `foliwake preview` sends a project folder's pages to the server and checks them (`page check` then
  checks what was sent), `foliwake dev` checks them on this computer, and other sources are read with
  `foliwake source sync`. The site README of create-foliwake says the same for `page check` in a linked folder.
- Updated dependencies [b6ee27d]
- Updated dependencies [148ad76]
  - create-foliwake@0.14.0
  - @foliwake/block-kit@0.14.0
  - @foliwake/blocks-contract@0.14.0
  - @foliwake/core-contract@0.14.0
  - @foliwake/server@0.14.0
  - @foliwake/site-check@0.14.0

## 0.13.0

### Patch Changes

- 13383d1: A config file may no longer name one of Foliwake's own variables as a credential. `foliwake dev --remote`
  (`foliwake.remote.json` and `--remote-auth-env`) and the `@foliwake/server` config (`passwordEnv`,
  `privateKeyEnv`, the hook's `secretEnv`, also of `@foliwake/next`'s revalidate handler) now apply the engine's
  rule: a variable the engine reads for itself, such as `FOLIWAKE_TOKEN` (the CI key), `FOLIWAKE_ADMIN_TOKEN` or
  `FOLIWAKE_AUTH_SECRET`, is refused before anything is read or sent, with a message that says to use a variable
  of the site's own instead (for example `MYSITE_PREVIEW_PASSWORD`). Before, a cloned repository's
  `foliwake.remote.json` could name `FOLIWAKE_TOKEN`, and `foliwake dev --remote` sent its value as the Basic
  password to the origin the same file names. The site credential defaults (`FOLIWAKE_PREVIEW_TOKEN`,
  `FOLIWAKE_STORAGE_*`, `FOLIWAKE_S3_*`) and a site's own `FOLIWAKE_` names (`FOLIWAKE_LIVE_PASSWORD`,
  `FOLIWAKE_HOOK_SECRET`) are still accepted.
- 6a3d8a2: `@foliwake/core-contract` exports the rule of a new site's ID, generated from the engine's contract
  (`rules.json`): `CREATED_SITE_ID`, `CREATED_SITE_ID_MAX`, `CREATED_SITE_ID_RULE` and `createdSiteIdProblem(id)`.
  The contract is synced from the current engine, so it also lists the procedures and error codes the engine has
  added since the last sync (`authors.*`, `pages.tree|list|search`, `sites.access`, `sources.enable|disable`, …);
  the API version stays 1.
  
  `create-foliwake` and `foliwake create | connect | site create` check a new site's ID with that rule instead of a
  copy of their own, and say it in the server's words: "Up to 12 characters: lowercase letters, digits and single
  hyphens; starts with a letter, ends with a letter or digit." The checks themselves are unchanged.
- Updated dependencies [13383d1]
- Updated dependencies [6a3d8a2]
  - @foliwake/server@0.13.0
  - @foliwake/core-contract@0.13.0
  - create-foliwake@0.13.0
  - @foliwake/block-kit@0.13.0
  - @foliwake/blocks-contract@0.13.0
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
- Updated dependencies [835fd54]
  - create-foliwake@0.12.1
  - @foliwake/block-kit@0.12.1
  - @foliwake/blocks-contract@0.12.1
  - @foliwake/core-contract@0.12.1
  - @foliwake/server@0.12.1
  - @foliwake/site-check@0.12.1

## 0.12.0

### Minor Changes

- 5c55ff8: Signing in works without a system keychain, as `foliwake create` should on a server or in a container. `login`,
  `create` and `connect` keep the token in the macOS Keychain, or in the Linux Secret Service only when a probe
  item is stored, read back and cleared before the code is shown; otherwise (also on Windows) in the 0600 file
  `credentials.json`, with one line that says where. There is no question and no failure any more. A keychain that
  refuses the token after the approval gives way to the file; when even the file cannot keep it, the new token is
  revoked on the server and the sign-in fails. `--insecure-storage` is on `create` and `connect` too and uses the
  file even where a keychain works. After a sign-in that failed, `create` prints the exact command that links the
  folder later (`cd <folder> && foliwake connect --create <id> --server <origin>`). The lifetime of a token that
  could not be revoked now says 30 days for an account with installation authority.

### Patch Changes

- Updated dependencies [fb45a71]
  - @foliwake/site-check@0.12.0
  - create-foliwake@0.12.0
  - @foliwake/block-kit@0.12.0
  - @foliwake/blocks-contract@0.12.0
  - @foliwake/core-contract@0.12.0
  - @foliwake/server@0.12.0

## 0.11.1

### Patch Changes

- Updated dependencies [038e7ee]
  - @foliwake/site-check@0.11.1
  - create-foliwake@0.11.1
  - @foliwake/block-kit@0.11.1
  - @foliwake/blocks-contract@0.11.1
  - @foliwake/core-contract@0.11.1
  - @foliwake/server@0.11.1

## 0.11.0

### Minor Changes

- 24e4a66: `npx foliwake` is enough for the whole quickstart, with Docker as the only other requirement.
  
  - `foliwake docker install | list | status | start | stop | restart | logs | link | update | backup | restore |
    configure | remove | exec` now ship in the CLI: they drive this computer's own `docker` and `docker compose`
    (Compose 2.24 or later) and need no engine checkout. They are the engine's commands, moved here: the same
    flags, texts, settings folder (`~/.config/foliwake/docker/<name>/`) and labels, so instances installed by
    either are the same.
  - `docker install` no longer asks for the image: it uses `ghcr.io/foliwake/foliwake:main` and names it in the
    «Ready» line; `--image` still pins a tag, digest or local build.
  - `foliwake dev` without `--remote` works without the engine on this computer: it runs the engine's own `dev` in a
    throwaway container of the Foliwake image (the image of the Docker instance the folder is linked to, or of the
    only one; `--image` names another). The folder is mounted at the same path, the port is published on
    127.0.0.1 only, the container runs as you and gets none of your environment. `--watch`, `--watch-polling`,
    `--config`, `--site` and `--content` are passed to it. It needs an image whose engine reads
    `FOLIWAKE_DEV_LISTEN_HOST`.
  - Commands that need the engine now say how to run them in a Foliwake server in Docker:
    `foliwake docker exec -- <command>`.
- c538cc2: `foliwake publish` in a linked folder publishes a preview built with new site code together with that code
  (foliwake/foliwake#10).
  
  - `foliwake preview` takes the code of the last commit; when that code is not live, it now says so: publishing
    the preview also releases that code, which changes every page of the site. It no longer prints a
    `publish --expect` command that the server would refuse.
  - `foliwake publish` then asks one question that names both the code and the pages. Yes: it releases the
    reviewed code, rebuilds the preview from the same source snapshots on that code (no new push) and publishes
    its pages, so live holds exactly the reviewed content and code. No: nothing changes, and it prints the two
    commands to do it by hand.
  - New flag `--with-code`: `publish --yes` alone never releases code and refuses such a preview, naming the flag;
    `publish --yes --with-code` does both.
  - When a step after the code release fails, it says that the code is live but the pages are not, with the
    command that finishes the publication and the one that rolls the code back.
  - A refused publication no longer always says "run preview again": it names the command that works for the
    refusal. "Published 1 page(s) did not succeed" now reads "Publishing 1 page failed".

### Patch Changes

- Updated dependencies [3434ce0]
  - create-foliwake@0.11.0
  - @foliwake/block-kit@0.11.0
  - @foliwake/blocks-contract@0.11.0
  - @foliwake/core-contract@0.11.0
  - @foliwake/server@0.11.0
  - @foliwake/site-check@0.11.0

## 0.10.2

### Patch Changes

- 964b5e5: Links point to the public documentation on foliwake.org (`docs.foliwake.org`, `sdk.foliwake.org`); the config
  schemas' `$id` is under `https://foliwake.org/schemas/`.
- Updated dependencies [964b5e5]
  - @foliwake/block-kit@0.10.2
  - @foliwake/blocks-contract@0.10.2
  - @foliwake/core-contract@0.10.2
  - create-foliwake@0.10.2
  - @foliwake/server@0.10.2
  - @foliwake/site-check@0.10.2

## 0.10.1

### Patch Changes

- Updated dependencies [55ffb45]
- Updated dependencies [44822ad]
- Updated dependencies [e448fbb]
  - @foliwake/server@0.10.1
  - @foliwake/site-check@0.10.1
  - create-foliwake@0.10.1
  - @foliwake/block-kit@0.10.1
  - @foliwake/blocks-contract@0.10.1
  - @foliwake/core-contract@0.10.1

## 0.10.0

### Minor Changes

- ea82b05: `foliwake site preview-token --site <id>` shows a site's preview token (HTTP Basic user `preview`) for an app that
  reads preview, as `FOLIWAKE_PREVIEW_TOKEN`. The server answers only site admins and writes an audit entry for every
  answer, without the value (core `sites.previewToken`, in the contract synced from the engine). A server without
  the operation says so.
- d53aa34: `npx @foliwake/next init` (bin `foliwake-next`, no extra dependencies) sets up a Next app: checks the site
  (discovery, `X-Code-Release` on `/index.plain.html`), writes `FOLIWAKE_URL` to `.env.local`, wraps `next.config` in
  `withFoliwake()` (two ES module forms; otherwise it prints the steps), and adds `app/foliwake/[...path]/route.ts`
  and `app/[...path]/page.tsx`. `--preview` adds a preview route behind a development-only `isAuthor()` and an empty
  `FOLIWAKE_PREVIEW_TOKEN=`; `--hook`, `--mount /pages`, `--dry-run`, `--json`, `--force` (only files it generated),
  `--yes` (or `CI=1`; needs `--url`), `--ignore-git-changes`, and `--check` to check an existing setup. Exit codes 0,
  1 (error) and 2 (input needed); env equivalents `FOLIWAKE_INIT_*`. It never writes or prints a secret value.
  `foliwake next init` in `@foliwake/cli` runs the same wizard.

### Patch Changes

- 886f4b4: The command reference in the README escapes `<…>` in flag descriptions, so they show on npm and on the documentation site.
- Updated dependencies [339fb47]
- Updated dependencies [ea82b05]
- Updated dependencies [69caab7]
- Updated dependencies [df85d39]
- Updated dependencies [0bb04d6]
  - @foliwake/blocks-contract@0.10.0
  - @foliwake/server@0.10.0
  - @foliwake/site-check@0.10.0
  - @foliwake/core-contract@0.10.0
  - @foliwake/block-kit@0.10.0
  - create-foliwake@0.10.0

## 0.9.0

### Minor Changes

- 0cfb15c: Organisations and site deletion: `foliwake org list`, `foliwake org create <id> [--name]` (the installation's owner;
  core `org.create`) and `foliwake site delete --site <id> [--confirm <id>] [--force]` (core `sites.delete`: refused
  while the site works, has live pages or is named by memberships, invitations or CI keys; its bucket is kept and the
  command says how to go on).
  
  `site create`, `connect --create` and `create --create-site` never leave the organisation to the server: `--org`, or
  the only organisation where the account may create sites (said), or asked in a terminal when there are several
  (refused without one, listing them). `connect --create` gets `--org` and `--repository`; the repository defaults to
  the folder's Git `origin` as an https:// address (`--repository none`: none). The "Next steps" after a new site no
  longer mention SSH secrets: a public repository needs no code token, a private one a read token; the workflows take
  a CI key made with `account keys create --site <id> --label github-actions`.
  
  The core contract adds `org.create` and `sites.delete` and their error codes.
- 69dee17: `source add`: `--list-title` (Drupal, per `--language`), `--plugin google-docs` with `--page <document link or
  ID>=<path>` (repeatable) and an optional `--folder`, and `--allow-private-host <host>` (the source's
  `operator.allowPrivateHosts`; the installation's owner only). A source whose connection check fails is no longer
  saved unless `--force`. When another source owns the whole site (`/`), it prints how to narrow that one first.
  `source check` checks a new source described with the same flags (`--id …`) without saving it.

### Patch Changes

- c8e7363: With the engine, `page check --content <dir>` (and every command with `--content`) in a folder linked to a site
  checks the local files with the folder's `foliwake.config.json` instead of refusing: `--content` names a folder on
  this computer, so it chooses the local runtime before the folder's link. `--server` with `--content` is still
  refused.
- Updated dependencies [003f643]
- Updated dependencies [0cfb15c]
- Updated dependencies [5a7ffdf]
- Updated dependencies [6dd1fd4]
  - @foliwake/server@0.9.0
  - @foliwake/core-contract@0.9.0
  - create-foliwake@0.9.0
  - @foliwake/blocks-contract@0.9.0
  - @foliwake/block-kit@0.9.0
  - @foliwake/site-check@0.9.0

## 0.8.0

### Patch Changes

- 8f83657: With the engine registered, an explicit `FOLIWAKE_SERVER` now wins over `FOLIWAKE_CONFIG`: a command goes to
  `--server`, then `--config`, then `FOLIWAKE_CONFIG` only while `FOLIWAKE_SERVER` is unset, then the folder's
  `.foliwake/connection.json`, `FOLIWAKE_SERVER`, `./foliwake.config.json`, the last `login`, else locally. The
  engine's Docker image sets `FOLIWAKE_CONFIG` for its own commands; a CI job or operator naming a server in the
  container now reaches it without clearing that variable.
- Updated dependencies [3edc810]
- Updated dependencies [7e70573]
  - @foliwake/core-contract@0.8.0
  - create-foliwake@0.8.0
  - @foliwake/block-kit@0.8.0
  - @foliwake/blocks-contract@0.8.0
  - @foliwake/server@0.8.0
  - @foliwake/site-check@0.8.0

## 0.7.0

### Minor Changes

- 3195ef3: `@foliwake/cli/local-runtime`: `registerLocalRuntime()`, the hook the Foliwake engine uses to run this package's
  commands on its own computer as an oclif plugin (`--config`, `--content`, `FOLIWAKE_CONFIG`,
  `./foliwake.config.json` in the engine's server order, `dev` served by the engine, `operation recover --break-lock`,
  phase timings and traces). `chooseTarget()` is exported for it. Without the engine nothing changes, except that
  `dev --remote --content|--config|--site` now says those flags do not apply with `--remote` (as the engine's `dev`
  does) instead of "Nonexistent flag".

### Patch Changes

- Updated dependencies [214dd98]
  - create-foliwake@0.7.0
  - @foliwake/block-kit@0.7.0
  - @foliwake/blocks-contract@0.7.0
  - @foliwake/core-contract@0.7.0
  - @foliwake/server@0.7.0
  - @foliwake/site-check@0.7.0

## 0.6.0

### Minor Changes

- a676091: `foliwake connect` links a project folder to a site in one step: a new site (as `site create`) or one you may
  develop (as `site link`), asked in a terminal or given with `--create <id>` / `--link <id>`; a linked folder is
  refused unless `--force`. The README carries a generated command reference (`pnpm cli:reference`).
- 796eb0d: `foliwake dev --remote [preview|live]` (and `--remote-url`) without the engine: the deployed site's pages with
  this checkout's `components/`, `scripts/` and `styles/`, the block kit from `@foliwake/block-kit`, `--watch`
  reloads with the checks of `@foliwake/site-check`. The block catalog (`/_dev/blocks`) answers that it needs the
  engine or the open block renderer.
- 243d817: New package: `foliwake` without the engine. `login`, `logout` and `whoami` against a Foliwake server, with the
  engine CLI's sign-ins (same keychain entries and `servers.json`), the server chosen by `--server`, the folder's
  `.foliwake/connection.json`, `FOLIWAKE_SERVER`, then the last login, and `FOLIWAKE_TOKEN` for CI keys.
- c8e05ad: The remote commands of `foliwake` without the engine: `site …`, `preview`/`publish` in a linked folder
  (`project …`), `source …`, `page …`, `code …`, `release rollback`, `migration …`, `branch …`, `operation …`,
  `credential …`, `account keys …`, and `create` (create-foliwake, then the site on your server). Texts and `--json`
  are the engine CLI's for the same answers; what needs a local configuration says it needs the engine.
- cf9750f: `foliwake servers` lists the servers this computer is signed in to and `foliwake servers use <server>` sets the
  default. A `login` to another server keeps the default unless `--default` is passed. `login` needs a server
  address (asked in a terminal); the reserved name `cloud` answers that Foliwake Cloud is not available yet.
- 5144ae1: New package `foliwake`: the short name of `@foliwake/cli` for `npx foliwake`; it runs `@foliwake/cli` of the
  same version and has no code of its own. `@foliwake/cli` exports its command entry as `@foliwake/cli/bin`.

### Patch Changes

- Updated dependencies [0d3a8d0]
  - @foliwake/core-contract@0.6.0
  - @foliwake/block-kit@0.6.0
  - @foliwake/blocks-contract@0.6.0
  - create-foliwake@0.6.0
  - @foliwake/server@0.6.0
  - @foliwake/site-check@0.6.0

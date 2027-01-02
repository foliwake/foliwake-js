# @foliwake/core-contract

## 0.35.0

### Minor Changes

- 2daa952: The check of site code knows two new settings of `collections/<name>.json`, as the Foliwake engine does:
  
  - `from.documents`: the records of a collection are Markdown documents, one folder for each record and one file for each
    language.
  - An output with `"format": "lookup"`: the public part of a collection, which the site answers as JSON for an app.
  
  A Foliwake server that is older refuses code with either of them. `@foliwake/core-contract` has the collections of
  previews and publications, and the withdrawal of a version. The `foliwake` command of npm has no options for them yet:
  use the command of the engine, for example `foliwake docker exec <name> -- publish --collection <collection>`.

## 0.34.0

### Patch Changes

- 3610063: The contract of the engine after CLI 0.33.0: `redirects.check` names the redirect tables it read (`tables`), and
  `redirects.list` says how many rules are withheld (`withheld`).

## 0.33.0

### Minor Changes

- 4323a51: The command line prints the pages that `languages` of the site code leaves out of the links between languages, after
  `preview`, `publish` (also with new code), `code release`, `code rollback` and `release rollback`: one line for each
  folder or ending and reason, such as ``1 page in /de (/de/odd): no `lang`; write `lang: de`.``, then how many pages are
  not listed, and once what to write. Nothing is printed when the server reports no such page; a server from before 1
  January 2027 reports none.
  
  `preview --json` and `publish --json` with new code have the report in the new field `leftOutLanguages`, when the
  server sends one. `@foliwake/core-contract` is the contract of that engine, with `leftOutLanguages` in the results of
  operations.

## 0.32.0

### Minor Changes

- 7992510: The command line shows what the server reports of a site's sitemap. After `publish`, `unpublish`, a code release, a
  rollback and `migration commit`: `Sitemap /sitemap.xml: 12 addresses.`, or `No sitemap:` and the reason. After
  `preview` and `migration prepare` also what would come and go against live. `operation recover` has the line under
  each change that it settled. `site status` has a row `Sitemap` for live, with the reason when there is none, and a row
  `Note` for each note of the server. Nothing is shown when the server reports nothing: the site code asks for no
  sitemap, or the server is from before the sitemap of `site.yaml` (1 January 2027).
  
  `@foliwake/core-contract` is the contract of that engine: `sitemap` in the results of operations, `live.sitemap` and
  `notes` in `sites.status`.
- 4df2fe4: Check a redirect table, list release rules and test old addresses with `foliwake redirects`. A file of addresses
  can become a CSV of missing paths to fill in. Use `--redirects` to preview the server copy, publish it alone or
  with pages, or review redirects when taking pages off live. Check the review for a replacement at the page's own
  address. Older servers can leave that row out until you unpublish the page, delete its file and preview again.
  Publication shows the changes and asks before leaving rows out. On servers that compare redirects, rollback
  shows changes to the table even when every page and the code stay the same.
  
  Project uploads keep redirect CSVs inline. The core contract includes paged comparisons, batch tests and the
  publication review. The CLI refuses to forward RPC requests through HTTP redirects.
- a318c59: Review folder moves such as `/old/*` to `/new/*` with page counts, examples and exceptions. Address tests
  identify the matching rule. Check and list up to 100,000 redirects per site on compatible servers, and test
  a file of 100,000 addresses. Large JSON reports use less memory. A check, review or rollback comparison
  that takes longer than two seconds to read says on stderr what it is reading and how far it is.
  Oversized project pushes explain how to use a synced source.

## 0.31.0

### Minor Changes

- a63fca6: Encrypted copies of a Docker instance in a bucket of their own. `foliwake docker backup-setup` asks for the bucket, its
  key and public keys of `age`, tries them, and keeps them in a private `backup.env`. `foliwake docker backup --to-remote`
  makes the archive of the whole instance, encrypts it, uploads it and reads it back; its exit code is 0 only when the new
  copy is good and recorded, and `--keep-local <n>` then deletes older archives of this command whose copy was verified.
  `foliwake docker backup-status` tells the age of the last good copy and exits 1 when there is none or it is older than
  30 hours; `docker status` has a line about it. `foliwake docker backup-timer` prints a systemd timer and a cron line for
  every night. `foliwake docker restore --from-remote backup.env --identity <key>` brings the instance back on a new
  computer that has nothing but these two files. On Windows this works in WSL. All of this needs a Foliwake image whose
  engine knows encrypted copies.
  
  `foliwake docker remove` also leaves `backup.env` in the settings folder, and names it.
  
  The commands clean up after themselves when the terminal or the SSH connection is lost (SIGHUP), as after Ctrl-C.
  
  `@foliwake/core-contract` is that of the engine's main: `redirects.check` and `redirects.test`, the optional
  `liveWrites` of `operations.recover`, and the optional `abandoned` of an operation.

## 0.30.0

### Minor Changes

- a65c933: Two commands that look and change nothing. `foliwake asset check` tells whether every `asset:` name in the working files
  here leads to something in the media catalog: a wrong name once, with each file and line. `foliwake asset unused` lists
  the items that no page of the live site, the preview and the working files here names, with what was checked and what
  was not; it is no list of items that may be deleted. Both exit 1 when something could not be looked at. They need a
  Foliwake engine with these questions: on this computer for the working files, on the server for `asset unused`.
  
  Working files prove something for `asset usage`, `asset unused` and the question before a picture is replaced only when
  the project that the engine reads is linked to the site that is asked; `FOLIWAKE_CONFIG`, `--config` and `--content` do
  not stand in for that. Uses in other files are told as not proven to be of the site, and stop a replacement as before.
  
  A refused command line of `foliwake asset` is exit 2 with `--json` too, and answers a small `error`. The address in a
  folder's link is no longer printed when it is not a valid one.
  
  `@foliwake/core-contract` has the query `media.unused`.
- 676ee0d: `foliwake source remove <id>` takes a paused content source whose pages are off live out of a site for good. It shows
  the plan of the server first (`--dry-run`: only that) and asks for the id of the source, or takes `--confirm <id>`
  without a terminal. Then it removes the source, makes a preview of every page and lets the server compare it; it never
  publishes. Run again after an interruption, it does only what is left. It needs a Foliwake server whose engine has the
  removal of sources; an older one is named as such.
  
  `@foliwake/core-contract` has the query `sources.removePlan`, the mutation `sources.remove` and their error codes, the
  code `CODE_SETTINGS_CHANGED`, and `retired` in the answer of `sources.list`.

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

## 0.28.0

No changes in this release.

## 0.27.0

### Minor Changes

- 17904c7: The media catalog takes files of any type. `foliwake asset add manual.pdf --as manuals/engine` makes a download of it; an
  mp3, geojson, csv, json, txt or fwix file named with `--as` becomes an item of its kind, which the server checks, and
  `--as-file` keeps a file as a download that nobody checks. Without `--as` a data file still gets a pointer. Large files go
  in parts and go on after a stop, large pictures too. Pages cannot link such files yet.
  
  - `asset fetch --item <name>` downloads the current file of an item, checked and never over a file that is there.
  - `asset ls --type` knows every kind; `show`, `usage`, `trash` and `restore` speak of all of them.
  - `asset export` writes the kind and the original extension into a second version of its list. `asset import` reads both
    versions, reads files in pieces and sends large ones in parts; an older CLI does not read the second version.
  - `--json`: an added item has its `kind`, and `reference` is `null` for one that pages cannot link.
  - A server whose storage or downloads are busy (`STORE_BUSY`, `DOWNLOADS_BUSY`) is asked again when it says so.
  
  Files other than pictures need a server whose engine takes them; an older one is named as such, and pictures work with it.
- 412520d: `foliwake release diff` shows before a publication how the current preview differs from live: first the pages that would
  lose pictures or files, then every page that is new, changed, moved or only on live, with its pictures and files by name
  and version, what happens to new code, and the `publish --expect` command for exactly this preview.
  
  - `--page <address or id>` shows one page alone. `--json` has everything, with stable codes.
  - Exit 0 when everything was compared, 1 when not or only in part; with `--exit-code`, 2 when there are warnings.
  
  It needs a server whose engine answers `channels.changes` with `detail`; an older one is named as such.

## 0.26.0

### Minor Changes

- e4c09dc: `foliwake asset trash <name>` puts a picture of the media catalog in the trash, `foliwake asset restore <name>` takes it out,
  and `foliwake asset ls --trash` lists what is there. The server refuses while a page of the live site or the preview shows
  the picture. Nothing is removed, and the names stay taken. Needs a server whose engine has a trash; an older one is named as
  such.
  
  Every change of the catalog (`add`, `mv`, `tag`, `trash`, `restore`, `import`) that is refused after a try without an answer
  asks what became of the request when the refusal does not settle it, and reports it as unknown until something does.
  
  `asset add`, `push --images`, `drafts` and `import` say when a name belongs to a picture in the trash, `asset show` and
  `usage` when the picture itself is there. `asset usage --json` has the `state` of the item.
  
  The core contract follows the engine: `media.trash`, `media.restore`, `state` and `trashed` of an item, `trashed` of
  `media.list`, and the outcome `trashed` of `media.createPlan`.

## 0.25.0

No changes in this release.

## 0.24.0

No changes in this release.

## 0.23.0

### Minor Changes

- ccdd78b: `foliwake asset export <folder>` copies the current pictures of a site's media catalog into a new folder, with a list of
  their names, titles, alt texts, tags and former names. The folder gets its name when every picture was read again and is that of the
  catalog; `--accept-missing` finishes without pictures the server lost. `foliwake asset import <folder>` adds them to the media catalog of a site under the same names, after a plan and a
  question (`--dry-run`, `--yes`). It leaves the items of the site as they are.
  
  The core contract follows the engine: `media.uses`, `withoutAlt` and `order` of `media.list`, `versions` of
  `media.resolve`.

## 0.22.0

### Minor Changes

- d2eedcd: `foliwake asset drafts` compares the draft pictures of a project (`.foliwake/drafts/signs/left-arm.png` is a draft of
  `asset:signs/left-arm`) with the site's media catalog: new, different, matches version N, not verified or invalid. A new,
  different or not verified draft has the command that sends it. The command sends and removes nothing, and exits 1 unless
  every draft matches.
  
  `foliwake preview` and `foliwake publish` of a linked folder say in one line on stderr how many drafts are not in the
  catalog as they are here. They go on as before, and say nothing in a project without drafts.
  
  The core contract follows the engine: `media.resolve`, `media.createPlan`, `media.tags` and `media.tree`, and pictures of
  the media catalog in the storage graph.

## 0.21.0

### Minor Changes

- f5f0b56: `foliwake inspect page <path|id:page-id> …` shows what up to five pages use in storage: the release record, the body,
  stored image copies and data files, with keys, sizes, whether each file is there, and what changed since the release
  before (`--diff`). It reads names, sizes and records only and changes nothing; the site's admins may run it. `--at`
  opens an earlier live release, `--preview` the preview, `--json` prints the whole document. A missing file or a
  partial answer is an answer: the exit code is 0, and what could not be read is said to be unreadable, never missing.
  Needs a server with `sites.storageGraph`.
- 9d4c902: `foliwake asset` puts pictures into the site's media catalog: `asset add` gives a picture a name (its path below
  `content/`, or `--as`) with a title, an alt text and tags, and `--update` makes a file the new version of an item;
  `asset ls`, `show`, `mv` and `tag` list, show, rename and tag items, all with `--json`; `asset push --images` adds every
  picture of the content folder. `asset request` tells what became of a change whose answer was lost. Data files keep their pointers. Pages cannot name an item yet. Needs a server whose
  engine has the core procedures `media.*`; an older one is named as such.
  
  An `asset` command that an error ends now tells what it had done before: in its text, and with `--json` in the answer,
  which has an `error`. Before, `--json` printed nothing then.
  
  `site reset-storage` of a site with a media catalog, which the server refuses, says so in its plan and asks for no
  confirmation.

## 0.20.0

No changes in this release.

## 0.19.0

No changes in this release.

## 0.18.0

### Minor Changes

- 65c77ab: Copies from the engine updated to foliwake/foliwake a2a141ca.
  
  - `@foliwake/core-contract` gains every API the engine added since the last copy: the storage-management procedures
    and their operation kinds, the Pages answers' `dataUpdated` filter and `dataKnown` / `dataUpdated` fields
    (structured content), the code-deploy gate `data` (an automatic release is held when a migration read collection
    data again) and the new error codes.
  - `@foliwake/site-check`: the structured-content checks gain file fields, refs shown in a display and picture kinds.
  - `@foliwake/client`: the indexed-file reader records its new source commit; its files are unchanged.

## 0.17.0

No changes in this release.

## 0.16.0

No changes in this release.

## 0.15.0

No changes in this release.

## 0.14.1

No changes in this release.

## 0.14.0

No changes in this release.

## 0.13.0

### Minor Changes

- 6a3d8a2: `@foliwake/core-contract` exports the rule of a new site's ID, generated from the engine's contract
  (`rules.json`): `CREATED_SITE_ID`, `CREATED_SITE_ID_MAX`, `CREATED_SITE_ID_RULE` and `createdSiteIdProblem(id)`.
  The contract is synced from the current engine, so it also lists the procedures and error codes the engine has
  added since the last sync (`authors.*`, `pages.tree|list|search`, `sites.access`, `sources.enable|disable`, …);
  the API version stays 1.
  
  `create-foliwake` and `foliwake create | connect | site create` check a new site's ID with that rule instead of a
  copy of their own, and say it in the server's words: "Up to 12 characters: lowercase letters, digits and single
  hyphens; starts with a letter, ends with a letter or digit." The checks themselves are unchanged.

## 0.12.1

No changes in this release.

## 0.12.0

No changes in this release.

## 0.11.1

No changes in this release.

## 0.11.0

No changes in this release.

## 0.10.2

### Patch Changes

- 964b5e5: Links point to the public documentation on foliwake.org (`docs.foliwake.org`, `sdk.foliwake.org`); the config
  schemas' `$id` is under `https://foliwake.org/schemas/`.

## 0.10.1

No changes in this release.

## 0.10.0

### Minor Changes

- ea82b05: `foliwake site preview-token --site <id>` shows a site's preview token (HTTP Basic user `preview`) for an app that
  reads preview, as `FOLIWAKE_PREVIEW_TOKEN`. The server answers only site admins and writes an audit entry for every
  answer, without the value (core `sites.previewToken`, in the contract synced from the engine). A server without
  the operation says so.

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

## 0.8.0

### Patch Changes

- 3edc810: The contract knows the engine's `SITE_HAS_NO_STORAGE` (category `refused`): a local project entry without storage
  was asked for work on a bucket (preview, publication, code release); such work runs on a server.

## 0.7.0

No changes in this release.

## 0.6.0

### Minor Changes

- 0d3a8d0: New package: the contract of Foliwake core over HTTP (`/api/rpc`), generated from the engine's router. Every
  procedure with its kind (`PROCEDURES`, `procedureType()`), the input and output types of each (`CoreProcedures`,
  `CoreInput`, `CoreOutput`, `CoreCaller`), the error categories and known codes (`ERROR_CATEGORIES`,
  `ERROR_CODES`, `CoreError`), and the API version and contract digest (`CORE_API`, `CONTRACT_DIGEST`) that a
  server's `GET /api/version` answers.

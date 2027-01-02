# @foliwake/cli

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

- Updated dependencies [b2cb388]
- Updated dependencies [2daa952]
- Updated dependencies [6ef5e85]
  - @foliwake/server@0.35.0
  - @foliwake/site-check@0.35.0
  - @foliwake/core-contract@0.35.0
  - create-foliwake@0.35.0
  - @foliwake/block-kit@0.35.0
  - @foliwake/blocks-contract@0.35.0

## 0.34.0

### Minor Changes

- 3cbc874: `foliwake docker` can let the instance's Varnish keep slices of large indexed files, in memory of their own. It is off
  by default.
  
  - `foliwake docker configure --cache-slices 256M` gives Varnish that memory; Varnish starts again with an empty cache.
  - `foliwake docker configure --offer-slices` then tells readers that slices exist. It is refused until Varnish was seen
    to have that memory.
  - `--cache-slices none` takes both back in one step; `--no-offer-slices` takes back the offer alone.
  - `foliwake docker status` has a line `Slices`: what is set, and whether Varnish has memory for them now.
  - `FOLIWAKE_SLICES` in your own lines of `.env` goes on working. These flags change nothing until that line is gone.
  - With slices on, earlier versions of this package refuse the instance's settings. Switch slices off before going back
    to one.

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
- 02c0711: - Exit codes agree with and without `--json`. A refusal of a complete command normally exits 1. A missing flag,
    value or required confirmation, or invalid JSON in `--input`, gives exit 2. `foliwake docker …` still exits 2
    for refusals and 1 when Docker fails. `--exit-code` uses 2 for findings. `operation recover --allow-live`
    exits 2 on a server too old to honor the list.
  - When live differs from `--expect`, `release rollback` exits 1 and names both releases. A missing preview for
    `page unpreview` or `page unpublish --redirects`, or a missing live release with `--latest-live`, also gives
    exit 1. Incomplete rollback `--input` gives exit 2, unless your role forbids the
    rollback: that is told first. `servers` now rejects unknown flags. With `--json`,
    command-line parsing errors keep the `error` object but omit the parser configuration and argument list.
  - For a named target, `release rollback`, `code rollback`, `page unpublish` and `page unpreview` stop before
    reading it when the server reports that your role forbids the action. If the role lookup fails, the reads
    proceed and the server checks the write. One-step rollback reads the plan first, even with `--yes`.
  - If somebody builds a preview while your pages are being sent, `preview` now stops instead of replacing theirs.
  - The server reads a table only once live code names it, so the first release of code that names a redirect or
    collection table of `content/` can go live without it. `preview` now warns of this (`PREVIEW_TABLES_UNREAD`) and
    says what to run after the release.
  - When the server refuses a redirect table without a message, the command uses the first available example to show
    the file, row and suggested fix.
  - `preview --json` and `publish --json` with new code include `sitemap` when the server reports it.
  - `publish --redirects` with nothing to change is `nothing` and exit 0, also without a terminal and `--yes`. It said
    "Nobody can be asked here" and exited 2.
  - `site status`: the row `Last` of an operation with more than five pages has their number and the first five.
  - The help of `page unpublish --redirects` no longer says that the table can go alone: the command always names pages.
  - The lines about pages that `languages` leaves out end with which pages were counted, when that may be the changed
    pages only. A rollback that keeps the same code counts changed pages. A rollback that changes code and a
    publication with new code count all pages.
- Updated dependencies [c3c9c5b]
- Updated dependencies [3610063]
  - create-foliwake@0.34.0
  - @foliwake/core-contract@0.34.0
  - @foliwake/block-kit@0.34.0
  - @foliwake/blocks-contract@0.34.0
  - @foliwake/server@0.34.0
  - @foliwake/site-check@0.34.0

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

### Patch Changes

- Updated dependencies [4323a51]
- Updated dependencies [4323a51]
  - @foliwake/core-contract@0.33.0
  - @foliwake/site-check@0.33.0
  - create-foliwake@0.33.0
  - @foliwake/block-kit@0.33.0
  - @foliwake/blocks-contract@0.33.0
  - @foliwake/server@0.33.0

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
- 7992510: **BREAKING** `connect --create` and `site create` no longer send the setting `sitemap` of the site's entry in
  `foliwake.config.json` to a new site, whatever it holds, and say so. It is not a setting of a site any more: a site
  asks for its sitemap with `sitemap: true` in `site.yaml` of its code. A typing error inside it no longer stops the
  command. A server from before 1 January 2027 still reads the setting: a new site there gets none from this
  command.
- 2a68ccf: **BREAKING** `foliwake operation recover` can bring a publication, rollback, unpublish or code release live that stopped
  on its way, and did so without a word. It now names each one (its pages, release or commit, when it began, and redirects
  as far as the server names them) and asks in a terminal. Without a terminal, or with `--json`, it needs `--yes` for
  that; else it settles nothing, prints the list and a full command, and exits 2.
  
  The printed command names the listed changes with the new `--allow-live <id>,<id>`: when another one may go live by the
  time it runs, it is refused with the new list.
  
  Scripts, timers and deploy jobs that run it for cache refreshes alone go on without `--yes`, as long as nothing may go
  live. Add `--yes` where an interrupted change should go live without anybody looking at it.
  
  A yes is for the list that was shown: when another change stops while the command runs, it is asked about again. With a
  server that is older than this question the command works as before, and says that it cannot tell what may go live; with
  `--allow-live` it refuses, because such a server cannot keep to the named changes.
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

### Patch Changes

- 7992510: The Compose file that `foliwake docker` writes names `FOLIWAKE_REDIRECT_ORIGINS`, as the Compose file of the engine
  does. The server got a line of your own in the instance's `.env` before too; the README now says when the variable is
  needed (a Cloudflare Worker or a reserve origin beside the server) and how to write it. `docker update` or
  `docker configure` writes the new file.
- 7992510: `source sync` printed "0 page(s)" when a retry got an old sync whose long lists the server had removed
  (`operation gc`). It now takes the number from the counts that the server keeps, and says since when the lists are
  gone.
- Updated dependencies [7992510]
- Updated dependencies [40e1b11]
- Updated dependencies [4df2fe4]
- Updated dependencies [a318c59]
- Updated dependencies [6fdd000]
  - @foliwake/core-contract@0.32.0
  - @foliwake/site-check@0.32.0
  - create-foliwake@0.32.0
  - @foliwake/block-kit@0.32.0
  - @foliwake/blocks-contract@0.32.0
  - @foliwake/server@0.32.0

## 0.31.0

### Minor Changes

- bcfb273: `foliwake docker backup` exits 1 when it could save only the data, because the image is older or the settings are not on
  this computer. The backup is written as before, and the command says that the settings are not in it. A nightly job now
  notices. The backup that `docker update` makes by itself goes on as before.
- ecc4f60: `foliwake docker backup` saves a whole instance: the data, its settings (`.env` and `compose.yaml`), which image ran,
  and files that `--include` names. The server keeps running. `foliwake docker restore --from <archive>` brings the
  instance back from that one file, on a new computer too, and leaves it stopped, on the exact image that ran; `foliwake
  docker start` then makes its containers from the restored settings. Into an instance that exists it restores the data
  and leaves the settings. `--image` names another image to restore with. The new `foliwake docker compare` compares
  each site with its bucket and changes nothing. All of this needs a Foliwake image that knows such archives. With an
  older one `backup` saves the data alone, as before, and says so. Older archives can still be restored.
  
  `docker restore --replace` needs an image that checks the whole archive before it touches the present data. With an
  older one it is refused; `--image` names a newer one. Without a name `docker restore` takes the instance that a new
  archive is of.
  
  `foliwake docker update` makes this backup before it writes the new settings, so the archive has the settings and the
  image that ran. An update that was stopped after Docker had switched the container is settled by the next one, before
  it begins: finished, with the refresh of the caches and the command that rolls back, or taken back when the image
  before is asked for. `docker start` and `docker restart` refuse while the servers of both images are there.
  
  The commands that change or start an instance exclude each other on one computer: a second one is refused at once and
  says which one runs.
  
  `foliwake docker remove` no longer deletes the backups in the settings folder of the instance. A helper container that
  could not be removed is named, with the command that removes it.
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
- bcfb273: `foliwake release diff --page <page>` printed a command that published every changed page. It now prints one for that
  page alone. For this `foliwake publish` has `--page <id or address>`, which may be given several times and also names a
  page that has no file in the folder. The commands that `foliwake publish` advises after a refusal, or when new code
  waits in the preview, name the files and pages that were chosen as well.
  
  When pages are named and none of them is there to publish, `foliwake publish` stops, also with `--with-code`: before, it
  released the new code alone. Pages named by ID or address need no `content/` folder.
  
  `foliwake publish` with new code checks that the pictures and data files of the chosen pages are still those of the
  reviewed preview, as far as the server tells them, and stops when one was replaced in Media since. Before it asks, it
  names the pages of which the server does not tell all, and says that texts such as alt texts are not compared.
  
  `release diff` and the question name redirects that go live with new code when the server accepts them then. When only
  the preview prepared for the release shows them, a terminal asks a second time before anything goes live; with `--yes`
  the command goes on and says it. When the server does not take the redirects as they are, what it says is printed.
- bcfb273: `foliwake asset add`, with and without `--update`, and `asset push --images` ask the server for the bytes of a file also
  when its item shows that file already. When the storage has lost them, the file is sent again and the command says that
  it is stored again (`storedAgain` with `--json`). The item does not change. Before, nothing was sent.
  When the server does not say that it has the file, because it refuses it or cannot check it, the command says so and
  exits 1.
- bcfb273: **BREAKING** `foliwake release rollback <release>`, `code rollback`, `page unpublish`, `account keys revoke` and
  `credential rm` acted at once, also with `--json`. They now ask in a terminal, and need `--yes` without one or with
  `--json`; else they change nothing and exit 2. Add `--yes` to scripts that run them.
  
  These still do not ask, since pipelines run them or they can be taken back: `code deploy`, `code release`,
  `migration commit`, `branch update`, `branch delete`, `code prepare` (which makes the first release of a new site),
  `page unpreview`, `asset trash` and `operation cancel`.
  
  **BREAKING** `publish` and `project unpublish` exit 2 instead of 1 when nobody agreed: without a terminal and `--yes`,
  and with `--yes` alone where there is new code. With `--json`, `source add` and a refusal for a missing `--yes` or
  `--confirm` exit 2 too, instead of 1.
  
  `--yes=false`, `--yes=0` and any other value counted as a yes. `--yes` with a value is now refused by every command.
  
  Questions are written to stderr. A command whose stdout goes into a pipe or a file asks in the terminal, where most
  commands refused. `foliwake docker …` and `foliwake create` go on asking on stdout, and only when that is a terminal.
  `--interactive` no longer asks where there is no terminal. `login --json` never asks for the server.
  With `--json`, `page replace`, `site delete` and `site reset-storage` no longer ask; they need `--yes` or `--confirm`.

### Patch Changes

- Updated dependencies [a63fca6]
- Updated dependencies [2e79f36]
- Updated dependencies [8636d75]
- Updated dependencies [5cf7ba8]
- Updated dependencies [2e79f36]
- Updated dependencies [23508ca]
  - @foliwake/core-contract@0.31.0
  - @foliwake/site-check@0.31.0
  - create-foliwake@0.31.0
  - @foliwake/block-kit@0.31.0
  - @foliwake/blocks-contract@0.31.0
  - @foliwake/server@0.31.0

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

### Patch Changes

- 007b1fc: `foliwake release diff` says when a data file of a page moved into Media with the same content, and no longer warns that
  it is lost. `--json` has these files as `movedToMedia`, and `detail.warnings` has no `PAGE_LOST_FILES` for a page whose
  files only moved. A file with other content, one that Media does not tell, one prepared for
  another file, and a picture are told as before.
- Updated dependencies [a65c933]
- Updated dependencies [676ee0d]
  - @foliwake/core-contract@0.30.0
  - create-foliwake@0.30.0
  - @foliwake/block-kit@0.30.0
  - @foliwake/blocks-contract@0.30.0
  - @foliwake/server@0.30.0
  - @foliwake/site-check@0.30.0

## 0.29.0

### Minor Changes

- 8324af5: `foliwake asset review`: look at draft pictures in your browser and choose which are sent.
  
  - A page on this computer shows every draft that `foliwake asset send` would list, large and beside the version it
    replaces, with the pages that use it. Keys choose, leave out, undo and lead on to the next undecided one. New pictures
    get their title, alt text and tags there.
  - The page writes the same list as `asset send --save` and shows the command that sends exactly this list. It sends
    nothing itself.
  - A draft can be chosen only after both sides were on the screen. When its file, the replaced version or the pages
    change meanwhile, also right before the list is written, the decision is gone.
  - The page is on `127.0.0.1` only, opens with an address that works once, and asks nobody but the command.
  - The list of `asset send --save` is now created readable by its owner only.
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

- Updated dependencies [2f7570e]
  - @foliwake/core-contract@0.29.0
  - @foliwake/site-check@0.29.0
  - create-foliwake@0.29.0
  - @foliwake/block-kit@0.29.0
  - @foliwake/blocks-contract@0.29.0
  - @foliwake/server@0.29.0

## 0.28.0

### Minor Changes

- 392e089: Linked files of the media catalog while you develop.
  
  - `foliwake asset fetch --item <name>` puts the file into the cache of this computer as well as into your folder. That
    is where `foliwake dev` of the engine looks for a file that is too large for it to download by itself. A file that is
    already in the cache or in your folder is not downloaded again, and the same file in your folder is no error any more;
    `--json` says with `written` whether it was written now. A different file there is still never written over.
  - `foliwake dev --remote` passes on the recordings, data files, indexed files and downloads of the deployed site, not
    only its pictures. These files are passed on as they come, of any size, with byte ranges, and an answer that does not
    fit the request is refused; pictures are sent whole, up to 32 MiB, as before.
    Files and pictures under the asset prefix of a site (`/news/_fw/media/…`) come through too.
  - `foliwake asset add`, `show` and `restore` print the link of a file that is no picture, `[title](asset:<name>)`,
    instead of saying that pages cannot link it yet; `--json` has it as `reference`, which is never `null` now, also in
    the answer of `restore`. The server needs an engine that links such files; an older one refuses the page.
  - An answer of the media catalog with a SHA-256, an extension or a name that no file can have is refused before anything
    uses it.
  - `asset fetch --item` and `asset fetch --beside` clone the cached file where the file system can, so that it takes no
    room twice. Ctrl-C removes an unfinished download from the cache too.

### Patch Changes

- 22a6576: `foliwake docker install` no longer looks as if it hangs: the download of the images shows docker's progress in a
  terminal, and every longer step of the `docker` commands is named before it starts and counts the seconds. A log gets
  plain lines. The images of Varnish and Jaeger are downloaded in the same visible step, also by `docker update` and
  `docker configure`, and `foliwake dev` and `foliwake page check` show the download of their image too.
  
  The question "Install?" is gone: the install starts after the last answer (`--yes` is still accepted). Ctrl-C during a
  download leaves no settings of a new instance behind. `docker update` and `docker configure` keep the new settings only
  once the new server runs; until then a failure or Ctrl-C puts the previous ones back. Ctrl-C during `docker backup` and
  `docker restore` ends the work and removes the helper container.
- @foliwake/block-kit@0.28.0
  - @foliwake/blocks-contract@0.28.0
  - @foliwake/core-contract@0.28.0
  - create-foliwake@0.28.0
  - @foliwake/server@0.28.0
  - @foliwake/site-check@0.28.0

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

### Patch Changes

- 2935608: One Ctrl-C always stops a command. It was lost when it came just as a progress line or a sign-in ended (`asset import`,
  `asset send`, `create`, `connect`), and the command went on until a second one.
- Updated dependencies [17904c7]
- Updated dependencies [412520d]
  - @foliwake/core-contract@0.27.0
  - create-foliwake@0.27.0
  - @foliwake/block-kit@0.27.0
  - @foliwake/blocks-contract@0.27.0
  - @foliwake/server@0.27.0
  - @foliwake/site-check@0.27.0

## 0.26.0

### Minor Changes

- 4bc3360: `foliwake asset send` sends draft pictures that were approved together. `--save <file>` writes a list of the drafts that are
  new or different, or of those named, with what each replaces and the pages that use it, and sends nothing. `--list <file>`
  checks the list against the drafts, the catalog and the pages, shows the plan and asks, then sends exactly the list; when
  one picture is not as listed, nothing is sent. Without a terminal `--dry-run` prints the SHA-256 of the list, and
  `--approved` takes it. After a stop the same command sends the rest.
  
  `foliwake asset drafts` prints the command that lists them when two or more drafts can be sent.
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

### Patch Changes

- 49ea928: `foliwake dev --remote --watch` can be open in many browser tabs. Each tab kept a connection of its own for the reload,
  and a browser opens only about six to one address, so a further tab loaded nothing. The tabs share one now; in a browser
  without shared workers each keeps its own, with that limit. A page opened just as the server restarts reloads too.
- 8992ff5: `foliwake asset export` goes on after it was killed while it wrote its own notes. It used to end with "attempt to write
  a readonly database" until the unfinished folder was removed.
- Updated dependencies [e4c09dc]
  - @foliwake/core-contract@0.26.0
  - create-foliwake@0.26.0
  - @foliwake/block-kit@0.26.0
  - @foliwake/blocks-contract@0.26.0
  - @foliwake/server@0.26.0
  - @foliwake/site-check@0.26.0

## 0.25.0

### Minor Changes

- f7df3e7: A project can keep its draft pictures in a folder of its choice: `"draftPicturesDir": "../content/.foliwake/drafts"` of a
  site in `foliwake.config.json`. `foliwake asset drafts` and the reminders of `preview` and `publish` look there, and
  name pictures that are left in `.foliwake/drafts`. This needs a Foliwake engine on this computer that knows the setting;
  without one the commands say so.
  
  `foliwake asset drafts` and `foliwake asset add` take `--config`. `asset add` takes a picture outside the current folder
  when it is in the drafts folder of the project; any other file there is refused as before.
  
  `foliwake connect` and `foliwake site create` leave the setting out: it is of the computer.

### Patch Changes

- @foliwake/block-kit@0.25.0
  - @foliwake/blocks-contract@0.25.0
  - @foliwake/core-contract@0.25.0
  - create-foliwake@0.25.0
  - @foliwake/server@0.25.0
  - @foliwake/site-check@0.25.0

## 0.24.0

### Minor Changes

- bdff69d: `foliwake asset usage <name>` tells which pages use a picture of the media catalog: live, in the preview and, with the
  Foliwake engine on this computer, in the working files of the project, with file and line. It says what it could not
  look at.
  
  `foliwake asset add --update` and `asset push --images --update` name the pages before they replace a picture that more
  than one page uses. They ask in a terminal; without one they refuse unless `--all-pages` is given. Scripts that replace
  shared pictures need the new flag.

### Patch Changes

- @foliwake/block-kit@0.24.0
  - @foliwake/blocks-contract@0.24.0
  - @foliwake/core-contract@0.24.0
  - create-foliwake@0.24.0
  - @foliwake/server@0.24.0
  - @foliwake/site-check@0.24.0

## 0.23.0

### Minor Changes

- ccdd78b: `foliwake asset export <folder>` copies the current pictures of a site's media catalog into a new folder, with a list of
  their names, titles, alt texts, tags and former names. The folder gets its name when every picture was read again and is that of the
  catalog; `--accept-missing` finishes without pictures the server lost. `foliwake asset import <folder>` adds them to the media catalog of a site under the same names, after a plan and a
  question (`--dry-run`, `--yes`). It leaves the items of the site as they are.
  
  The core contract follows the engine: `media.uses`, `withoutAlt` and `order` of `media.list`, `versions` of
  `media.resolve`.

### Patch Changes

- Updated dependencies [ccdd78b]
  - @foliwake/core-contract@0.23.0
  - create-foliwake@0.23.0
  - @foliwake/block-kit@0.23.0
  - @foliwake/blocks-contract@0.23.0
  - @foliwake/server@0.23.0
  - @foliwake/site-check@0.23.0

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

### Patch Changes

- d2eedcd: `foliwake asset add` with `--alt`, `--title` or `--tag` for a picture that is in the media catalog already changed nothing
  and did not say so. It now names what it did not change and prints the command that does (`--update`); `--json` has the
  names in `notSet`.
- Updated dependencies [d2eedcd]
  - @foliwake/core-contract@0.22.0
  - create-foliwake@0.22.0
  - @foliwake/block-kit@0.22.0
  - @foliwake/blocks-contract@0.22.0
  - @foliwake/server@0.22.0
  - @foliwake/site-check@0.22.0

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

### Patch Changes

- Updated dependencies [f5f0b56]
- Updated dependencies [9d4c902]
  - @foliwake/core-contract@0.21.0
  - create-foliwake@0.21.0
  - @foliwake/block-kit@0.21.0
  - @foliwake/blocks-contract@0.21.0
  - @foliwake/server@0.21.0
  - @foliwake/site-check@0.21.0

## 0.20.0

### Minor Changes

- 6565c27: `foliwake` can say at the end of a command, on stderr, when npm has a newer `@foliwake/cli`, and when a server that
  the command sent a core operation or `foliwake asset` request to speaks another core API version (`GET /api/version`)
  than the CLI: update the CLI, or update the server. The answers come from checks made in the background, at most once
  per UTC day for npm and for each server while the settings folder can be written, and are shown from the next command
  on. The checks send no token, cookie or user agent. They are off with `--json` or `FOLIWAKE_CONTENT_TYPE=json`,
  without a terminal, when `CI` or a common CI service variable is set, with `FOLIWAKE_NO_UPDATE_CHECK=1` or
  `NO_UPDATE_NOTIFIER`.
  
  New `foliwake update`: on macOS and Linux it can update a globally npm-installed copy of `@foliwake/cli`, without sudo
  and after showing the command and asking (`--yes` without a terminal). npm runs as an absolute executable in its
  global install, not in the current folder, and only when it names the global folder this CLI is in. The update counts
  as done only when the new version is read back from that folder. Global installs of pnpm, Yarn and Bun, npm on other
  systems (Windows included), project dependencies and `npx` runs get the command to run, or an explanation where there
  is none to name, and nothing is changed. `--check` only reports; `--json` answers
  `{ current, latest, method, command, updated, installed }`.

### Patch Changes

- @foliwake/block-kit@0.20.0
  - @foliwake/blocks-contract@0.20.0
  - @foliwake/core-contract@0.20.0
  - create-foliwake@0.20.0
  - @foliwake/server@0.20.0
  - @foliwake/site-check@0.20.0

## 0.19.0

### Patch Changes

- Updated dependencies [9716cb4]
  - @foliwake/block-kit@0.19.0
  - create-foliwake@0.19.0
  - @foliwake/blocks-contract@0.19.0
  - @foliwake/core-contract@0.19.0
  - @foliwake/server@0.19.0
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

- Updated dependencies [1cf225c]
- Updated dependencies [65c77ab]
- Updated dependencies [2a64a0f]
  - create-foliwake@0.18.0
  - @foliwake/core-contract@0.18.0
  - @foliwake/site-check@0.18.0
  - @foliwake/block-kit@0.18.0
  - @foliwake/blocks-contract@0.18.0
  - @foliwake/server@0.18.0

## 0.17.0

### Patch Changes

- Updated dependencies [cb732df]
- Updated dependencies [eb4827e]
  - create-foliwake@0.17.0
  - @foliwake/block-kit@0.17.0
  - @foliwake/blocks-contract@0.17.0
  - @foliwake/core-contract@0.17.0
  - @foliwake/server@0.17.0
  - @foliwake/site-check@0.17.0

## 0.16.0

### Minor Changes

- 18891af: `foliwake asset add`, `push`, `status` and `fetch`: large data files go into the site's store, and small pointer files
  (`<file>.ptr`) into your repository. Until now only the engine's own command had them.
  
  - `npx foliwake asset add content/data/stops.fwix` uploads the file in parts, goes on after an interruption, and writes
    the pointer and the `.gitignore` line only after the server has the file.
  - `asset push` does this for every data file over 256 KiB of a folder, `asset status` lists what the server has, and
    `asset fetch --beside` brings the files back in another clone.
  - The site and the server are named on stderr. A refusal says the next step, for example on a site that has no code
    release yet.
  - A large transfer shows its progress in one line: percent, speed and time left, then the check on the server.
    `foliwake preview` shows it too.
  - `foliwake preview` waits when the server still checks a large file or is busy checking others.
  - A file that the server refuses, or that cannot be read, does not stop the other files of `asset add`, `push` and
    `fetch`: each is named, with the bytes that were sent of it, and the command exits 1.
- 740208d: Start from a demo with one command: `npx foliwake create my-australia --template australia`, or
  `npm create foliwake@latest my-australia -- --template australia`. `--template` takes the name of a demo of the
  Foliwake showroom besides `minimal` and `examples`. The demo is downloaded from GitHub with Node alone, checked, named
  after your folder and committed as the first commit. The built-in templates still need no network. In the API of
  `create-foliwake`, `template` of a request is now any string, and a result has `demo`.
- 1d0eebf: `foliwake connect --create` and `foliwake site create` no longer ignore `foliwake.config.json`.
  
  - The new site takes the settings that say how `content/` is read: `mappings`, `owns` and `displayName` of its source,
    and `media`, `sitemap`, `codeRelease` and `files` (or its older name `data`) of the site. They come from the commit
    that is sent, and the output names what it took.
  - What a new site cannot take (other sources, unknown settings) stops the command before anything is created, with a
    list. The new flag `--skip-settings` creates the site without them and still takes the others. Wrong values, and file
    kinds in `files.limits` that the server does not have, are found by the server only.
  - When the server refuses the settings, the site exists already. The command exits 1 and prints the `foliwake site set`
    commands that set them. `connect` and `site create` now print problems on stderr with `--json` too.
  - `foliwake preview` of a site that was created without code names the missing first release before it sends anything.
    Before, it ended with `SITE_NOT_ADOPTED`, which names another cause.
- fbbf5f1: `foliwake page check` in a project folder (`foliwake.config.json`) that is not linked to a site now checks that project.
  Before, it checked a site of the server you were signed in to, and its pass said nothing about your pages.
  
  - Without the engine on this computer, the check runs the engine in Docker, as `foliwake dev` does. Without Docker it
    fails and never uses a server instead. It also refuses folders that the container would not see. `--json` prints one
    object in every case; when nothing was checked, its `error.code` is `PROJECT_NOT_CHECKED`.
  - **BREAKING**: other commands for one site (`site status`, `page unpublish`, `source sync` and so on) stop in such a
    folder instead of using your default server, also with `--site`. Link the folder with `foliwake connect`, or name the
    server: `foliwake site status --site docs` becomes
    `foliwake site status --site docs --server https://foliwake.example` (or set `FOLIWAKE_SERVER`). Linked folders,
    `--server` and `FOLIWAKE_SERVER` work as before.
  - Commands that go to a server name the server on stderr, and for one site the site and what chose them, also with
    `--json`.
- 87b67a2: `foliwake preview` sends indexed files (`.fwix`), and leaves nothing out without a word.
  
  - The kinds of data files a preview sends now come from the engine's own registry. Indexed files were missing, so a
    page that links one could not be previewed or published from a project folder.
  - Every file of `content/` that a preview does not send (another type, a symbolic link) is named. When the server has
    kinds of data files that this version does not know, the preview names those kinds.
  - `preview --json` has the new fields `notSent`, `unknownKinds` and `problems`. `preview`, `publish` and
    `project unpublish` now print problems on stderr with `--json` too.
  - When the server does not accept the pages or cannot build the preview, `preview` prints each problem with its page,
    line and fix; `--verbose` adds the attempt and the engine's own text. Before, it said only that "its result says why".
  - A refused `publish` prints the problems of the pages too.
- efd3fbf: `foliwake publish` of a preview with new site code now makes the code and the pages live as **one release**, so one
  `foliwake release rollback` takes back both. Before, the code went live first and the pages in a second release: one
  rollback took back only the pages, and the live site showed the old pages on the new code in between.
  
  - Nothing goes live until the whole release is ready: when the preparation or the release is refused, live stays as it
    was. A role that may not release code is told before anything changes.
  - With paths, new pages that you did not choose stay off live. New code takes every live page as the preview has it, so
    the publication is refused, with the names, when a live page you did not choose has edits too.
  - `publish` never takes a preview that nobody reviewed: when a refused release had already replaced the reviewed
    preview, and after a release with new code, the next `publish` needs a new `foliwake preview`.
  - When the server's answer does not arrive, the outcome is reported as unknown, and nothing is sent again. This holds
    for publications of pages and for `project unpublish` too.
  - **BREAKING** for scripts that read `--json`: a publication with new code answers `operation: null`, and `pages` is
    empty when nothing went live. New fields: `outcome` (`published`, `nothing`, `refused`, `unknown`), `siteRelease` and
    `messages`. `project unpublish --json` answers the same fields, with the outcome `unpublished`.
  - Where new code already waits in the preview (`migration prepare`), `publish --with-code` releases it with the pages;
    without the flag only the pages go live, as before.
  - The hint after `foliwake preview` names the publish commands that work in the linked folder.

### Patch Changes

- Updated dependencies [740208d]
  - create-foliwake@0.16.0
  - @foliwake/block-kit@0.16.0
  - @foliwake/blocks-contract@0.16.0
  - @foliwake/core-contract@0.16.0
  - @foliwake/server@0.16.0
  - @foliwake/site-check@0.16.0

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

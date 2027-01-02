# @foliwake/cli

Part of [Foliwake](https://foliwake.org), which publishes websites from Drupal, Google Docs, Google Drive or Git as
fast, finished pages that keep running without the CMS.

The `foliwake` command without the Foliwake engine: install a Foliwake server in Docker on your computer, sign in
to a Foliwake server and run your site's commands there. This package renders and stores no content itself: the
server does the work, as it does for the dashboard, and `dev` runs the engine's own development server in Docker.

```sh
npx foliwake docker install            # a Foliwake server in Docker: http://localhost:8080
npx foliwake create my-site            # a site frontend, created and linked on that server
cd my-site && npx foliwake dev --watch # the working files at http://127.0.0.1:3000/
```

Docker (with Compose 2.24 or later) is the only other requirement. Foliwake Cloud is not available yet: sign in to
your own Foliwake server (`foliwake docker install`, or one your team runs). The server name `cloud` is reserved
for it.

Or install it: `npm i -g @foliwake/cli`, then `foliwake …`. Node.js 22.22 or later. In a terminal the commands it
prints have the form you can run: `npx foliwake …` when npx fetched it for this run (also `pnpm dlx`, `bunx` and `yarn
dlx`) or when it is a dependency of the project you are in, else `foliwake …`. Logs and `--json` always have `foliwake
…`.

## Signing in

`foliwake login <server>` signs this computer in through the browser with a one-time code (`--no-browser` only
prints the approval address; without a server it asks for one in a terminal). The token is kept in the macOS
Keychain, or in the Linux Secret Service when one is running (the CLI checks that it stores before it shows the
code). Without a system keychain (a server, a container, Windows) the token is kept in
`~/.config/foliwake/credentials.json`, a 0600 file (readable only by you, except on Windows), and the CLI says so.
`--insecure-storage` (on `login`, `create` and `connect`) uses that file even where a keychain works. A keychain
that refuses the token after the approval gives way to the file; a token that cannot be kept at all is revoked.
The list of servers, without secrets, is `~/.config/foliwake/servers.json` (`FOLIWAKE_CONFIG_DIR` moves both).
These are the same places the engine's own `foliwake` uses, so a sign-in made with either works for both.
`foliwake logout` revokes the token on the server and forgets it here;
`foliwake whoami` shows the server, your account and what it may do.

You can be signed in to several servers. The first sign-in becomes the default server of commands that name
none; a later `login` keeps the default unless you pass `--default`. `foliwake servers` lists the servers with
their account and organisations (`*` marks the default, `--json` for scripts); `foliwake servers use <server>`
changes the default.

## Commands

Each command calls one operation of the server and prints the same text and `--json` as the engine's own
`foliwake` for that command.

- `login`, `logout`, `whoami`, `servers`, `servers use`
- `connect`: link this folder to a new or an existing site
- `create [folder]`: a new site frontend (`create-foliwake`), then `--create-site` / `--link-site <id>` or, in
  a terminal, «Connect to a Foliwake server?»
- `site list | status | show | set | edit | history | adopt | reset-storage | create | link | unlink`
- `preview`, `publish [paths]` (= `project preview | publish` in a folder linked to a site), `project unpublish`
- `source list | sync | pending | plugins | adopt-pages | add | check | mappings check | remove`
  (see [Remove a source for good](#remove-a-source-for-good))
- `page check | changes | replace | unpreview | unpublish`
- `code prepare | release | deploy | rollback`, `release diff | rollback`, `migration prepare | commit`
  (see [Before you publish](#before-you-publish))
- `branch list | history | update | delete | bootstrap`
- `operation get | list | cancel | recover`
- `credential set | list | rm`
- `account keys create | list | revoke`
- `docker install | list | status | start | stop | restart | logs | link | update | backup | restore | compare |
  configure | remove | exec`, and `docker backup-setup | backup-status | backup-timer` for
  [encrypted copies](#keep-encrypted-copies-in-a-bucket): Foliwake servers in Docker on this computer (see
  [Docker](#docker))
- `dev [--watch]`: the working files with live diagnostics, served by the engine in Docker (see [dev](#dev))
- `dev --remote [preview|live]`, `dev --remote-url <url>`: your blocks over a deployed site's pages
- `update [--check]`: this CLI to the latest @foliwake/cli on npm (see [Updates](#updates))

`foliwake <command> --help` describes each; `--debug` prints the underlying error. The full list with flags
is under [Command reference](#command-reference).

`foliwake connect` links a project folder to a site in one step: in a terminal it asks which server (signing
in when needed), then whether to create a new site (as `site create`, the folder name suggested as its id) or
link one you may develop (as `site link`); without a terminal, `--create <id>` or `--link <id>`. A folder that
is linked already is refused: `--force` replaces the link, `foliwake site unlink` removes it.

`connect` and `create` offer your default server (`foliwake servers use` changes it), then those that run in Docker on
this computer, by their names, then the others this computer knows, and only those that answer as Foliwake servers.
Enter takes the default one; a server of this computer is chosen in advance only when you have used none before. When
there is none, `create` has chosen "Not now" in advance, and `connect` says how to get one. When a site has the
folder's id already, Enter changes nothing: choose whether to link it or to create one with another id.

A new site ends with the next step, `foliwake preview`. When the folder has a Git `origin`, or `--repository` names a
repository, what deploying from it needs follows, with the values of this site: the read token, the CI key, the
repository variables and the two switches. GitHub cannot reach a server on your own computer, so there a link leads to
the [guide](https://docs.foliwake.org/guide/branch-previews#connect-the-repository) instead, as without a repository;
the installation's owner adds a repository to a site with
`foliwake site set code.repository <https address> --site <id>`.

A new site (`connect --create`, `site create`) takes the settings of `foliwake.config.json` that say how `content/` is
read: `mappings`, `owns` and `displayName` of the enabled source that reads `content/`, and `media`,
`codeRelease`, `files` (or `data`) and `collections` of the site. When the last commit is sent, they come from the file
in that commit, and the output says so; with `--no-code` they come from the file in the folder.

- Other enabled sources and unknown settings, also inside `media`, `files`, `collections` and the address
  rules, stop the command before anything is created, and it names them. `--skip-settings` creates the site without
  them; the settings it can take are still taken. Address rules with an unknown key are left out together, and so is
  what is not valid without the unknown key, such as `media.resize: cdn` without its `cdnBase`; a known setting that
  is lost this way is named too.
- `sitemap` of the site's entry is never sent, whatever it holds, and the command says so: it is not a setting of a
  site any more. A site asks for its sitemap with `sitemap: true` in `site.yaml` of its code, and the server sets the
  live address. A server from before that change gets no sitemap setting from this command either.
- Values are the server's to judge, and so are the names of the file kinds in `files.limits`: which kinds there are
  depends on the version of the server. A wrong one is refused after the site was created (see below). One value is
  known here: `collections` is `{}` or absent, so any other value is named before anything is created, like an
  unknown key.
- A collection of the code (`collections/<name>.json`, of the same commit) that reads `content/` under another source
  id than `content`, or a source no entry has, stops the command too: a new site reads `content/` as the source
  `content`, and the engine finds a collection's source by its exact id (`COLLECTION_SOURCE_UNKNOWN`). The message says
  how to align them: no `source` in the collection's `from` (or `"source": "content"`), and the id `content` for the
  source of `content/` in `foliwake.config.json`. `--skip-settings` creates the site anyway and names them.
- All of this is checked before anything is written: before the code's Git bundle is made, and, for `foliwake create`
  and `connect --create <id>` in a terminal, before a server is asked or signed in to.
- A file that is no JSON, or has no list of `sites` or `sources`, always stops the command.
- Addresses, caches and the branch settings of `code` are the server owner's: they are named and not taken.
- The settings are put on the site right after its creation. When the server refuses them, the command ends with exit 1,
  but the site exists and the folder is linked to it. `connect --json` then answers `created: true` with the site,
  `site create --json` the creation that succeeded, in `operation` and `result`. The reason and the `foliwake site set`
  commands that set them are on stderr, also with `--json`.

### Commands that ask first

What takes something off live, or away for good, asks in a terminal before it does it: `release rollback`,
`code rollback`, `page unpublish`, `project unpublish`, `account keys revoke` and `credential rm`; `publish`,
`page replace`, `source add` and `asset import` ask too. Without a terminal, and with `--json`, nobody is asked. The
command then needs `--yes`; without it, it changes nothing and exits 2. `--yes` takes no value: `--yes=false` is
refused. A question is read from stdin and written to stderr, so `foliwake … | tee log` still asks;
`foliwake docker …` and `foliwake create` write theirs to stdout, so with a pipe they do not. `--interactive` asks
nobody who has no terminal. `--json` is only a format of the answer, and `--expect` and `--latest-live` only say which
release you saw: none of them is a yes. Without a release, `release rollback --json` prints the plan and changes
nothing.

The same exit codes apply with and without `--json`. A missing flag, value or required confirmation gives exit 2.
Refusing a complete command normally gives exit 1. For example, the live release differs from `--expect`, your
role forbids the action, or there is nothing to remove. These commands have special rules.

- `foliwake docker …` exits 2 for a refusal and 1 when Docker fails.
- Commands with `--exit-code` use 2 to report findings, such as a tested address returning 404.
- `operation recover --allow-live` exits 2 if the server is too old to limit recovery to the named changes.

For a named release, `release rollback` checks your role on the server before comparing releases. `code rollback`,
`page unpublish` and `page unpreview` also check before reading their targets. An explicit denial gives
`ROLE_FORBIDS`. If the role lookup fails, including on older servers, the reads proceed and the server checks
any write. One step back reads the plan first, even with `--yes`, so readers can see it with `--json`.

`operation recover` asks only when something may go live. A publication, rollback, unpublish or code release can stop
on its way, so that nobody knows whether it arrived; recovery may bring it live now. The command names each one: its
pages, release or commit, when it began, and redirects that go with it. The server does not always know about
redirects; where none are named, the command says that they may change too.

- When nothing may go live, for example when only cache refreshes wait, it asks nothing and needs no `--yes`.
- Else, without a terminal and with `--json`, it settles nothing and exits 2. The list and a full command with `--yes`
  are on stderr. With `--json` the answer has them too, in `mayGoLive` and `command`; `redirects` there is `true`, or
  `null` when the server does not say.
- That command names the listed changes with `--allow-live <id>,<id>`. When another change may go live by the time it
  runs, it settles nothing, prints the new list and exits 2, in a terminal too. `--allow-live` alone is no yes.
- A yes is for the list that was shown. When another change stops while the command runs, a terminal shows the new list
  and asks again, and `--yes` alone exits 2.
- When the list cannot be read, `mayGoLive` is `null`, and a yes is for whatever stopped on its way, unless
  `--allow-live` names the changes.
- `--break-lock` comes after the yes. When the list cannot be read or changes meanwhile, the question can come after it.
- A server that is older than this question cannot tell what may go live. The command says so and goes on without a yes.
  With `--allow-live` it refuses and exits 2, because such a server cannot keep to the named changes.
- `--allow-live` and `--input` do not go together: name the changes in the `liveWrites` of `--input`.

`site delete`, `site reset-storage` and `source remove` want the id typed; `--confirm <id>` does the same in scripts.

These do not ask, because pipelines run them or because they can be taken back: `code deploy`, `code release`,
`migration commit` and `branch update | delete`, which name the release, selection or run they go by; `code prepare`,
which makes the first release of a new site, without pages; `page unpreview`, `asset trash` and `operation cancel`.

## Which server a command calls

1. `--server <origin or host>`;
2. the server of this folder's `.foliwake/connection.json` (written by `site create` and `site link`), whose
   site is also the default for `--site`;
3. `FOLIWAKE_SERVER`;
4. the default server (the first `login`, or the one `servers use` chose).

Without any of these a command stops and says so. `FOLIWAKE_CONFIG` is not read, and `--config` or `--content` answer
that they need the engine (`dev` excepted: it passes them to the engine in Docker).

## CI

Create a CI key on the server (`foliwake account keys create`), then set `FOLIWAKE_SERVER` and
`FOLIWAKE_TOKEN` in the job. The key is sent only to `FOLIWAKE_SERVER`, never to a server another flag names.

## In a project folder

A folder with a `foliwake.config.json` that is not linked to a site is a local project. The default server (4 above) is
not used there for a command that works on one site, so that it never acts on a site the project has nothing to do with.

- `page check` checks the files of the project. Without the engine on this computer it runs the engine in Docker, with
  the same image as `dev`, this folder mounted and no network.
- Every other command for one site stops and says what to add: link the folder with `foliwake connect`, or pass
  `--server` (or set `FOLIWAKE_SERVER`). `--site` alone is not enough, because another server can have a site of the
  same name: `foliwake page unpublish home --site docs --latest-live` would act on the default server's `docs`.
- Commands for the whole server, such as `site list` and `whoami`, use the default server as everywhere.

Commands that go to a server name it on stderr, also with `--json`. For one site they name the site too, and what chose
them: `Site docs (--site) on https://foliwake.example (FOLIWAKE_SERVER)`.

**What a pass of `page check` means.** With `--server`, `FOLIWAKE_SERVER` or in a linked folder it checks the server's
copy of the pages: what was last sent or synced, not the files of this checkout. A CI job that must know whether its
checkout is right needs the local check, which needs Docker and a folder without a link. The local check refuses a
folder it cannot read completely: a source or `code.root` that is missing, cannot be read, is outside the project, or
is reached through a symbolic link (name the real folder instead). Below these folders the engine reports what it
cannot read, but it skips symbolic links without a word.

`page check --json` prints one JSON object on stdout:

| Case | stdout | Exit |
| --- | --- | --- |
| Checked, no errors | `{ "pages", "errors", "warnings", "provisional", "diagnostics" }` | 0 |
| Checked, errors found | the same, `errors` above 0 | 1 |
| The engine or the server refused | `{ "error": { "code", "message", … } }` | 1 |
| Not checked: the folder was refused, or Docker does not answer | `{ "error": { "code": "PROJECT_NOT_CHECKED", … } }` | 2 |
| Not checked: no `docker` command, Docker could not run the engine, or its answer is no finished check | the same | 1 |

## Docker

`foliwake docker install` installs a Foliwake server in Docker. In a terminal it asks for your e-mail address, shows
what it decided (name, address, storage, traces) and asks once whether to change any of it; flags answer in advance,
and `--yes` takes the defaults. The image is never asked: `--image` pins a tag, digest or local build. It then
writes `~/.config/foliwake/docker/<name>/compose.yaml` and `.env` (0600), downloads `ghcr.io/foliwake/foliwake:main`
(and Varnish or Jaeger when chosen), starts it, waits until it is healthy and prints the owner's one-time sign-in
link. The work begins after the last question. The `docker` commands drive this computer's own `docker` and `docker
compose` (Docker Desktop, OrbStack, colima or the Docker engine; Compose 2.24 or later) and find instances by their
`dev.foliwake.*` labels. Those that need the engine run it in a container of the instance's image: `link` and `exec`
in the server container, `backup` and `restore` in a helper container on the data volume, `compare` in either. The
engine's Docker guide describes every command.

The `docker` commands name each longer step before it starts (`install`: the downloads, the start, reading the
sign-in link). In a terminal docker shows its own progress of a download, and the other steps count the seconds.
Without a terminal, plain lines are printed instead: one before a step, one after it or its result, and one now and
then while it lasts. All of this goes to stderr. `foliwake dev` and `foliwake page check` show the download of their
image in the same way when the engine does not have it yet.

Images are downloaded for the platform Compose starts them on (`DOCKER_DEFAULT_PLATFORM`, from your environment or the
instance's `.env`), and the start itself downloads nothing. `docker update` and `docker configure` keep the new settings
only once the new server runs: when anything before fails, or you stop it with Ctrl-C, the settings that were there come
back. When Docker had switched the container by then, the next `docker update` first finishes that update, to the image
it was going to, with the refresh of the caches and the command that rolls back; asked for the image before, it goes
back instead. Until then two server containers can be there: `docker start` and `docker restart` refuse them. A download
of `docker install` that fails or is stopped leaves no settings of a new instance. Ctrl-C, SIGTERM or a lost SSH
connection during a backup or a restore ends the work and removes its helper container; a restore says whether the data
of the stopped server may have been changed.

### Slices of large indexed files

An indexed file over 8 MiB is sent by ranges, which no cache keeps. The server can also send it in slices of 16 KiB
that browsers and the instance's Varnish (`--cache varnish`) keep. This is off by default, and is switched on in two
steps:

```sh
foliwake docker configure --cache-slices 256M   # Varnish gets memory for slices alone
foliwake docker configure --offer-slices        # readers are told that slices exist
```

- **The first step** starts Varnish again: the live sites do not answer meanwhile (4 to 15 seconds in our trials, and
  that is no limit), and its cache is empty afterwards. The memory is in addition to that of the pages
  (`VARNISH_SIZE`, 256M by default), and all sites of the server share it. Slices never push a page out.
- **The second step** is refused, and changes nothing, until Varnish was seen to have that memory. It starts the server
  again, and holds for every site of the server.
- **Later commands** leave both as they are set. While Varnish has no memory for slices, for example after an update to
  an engine that does not know them, it stores none and passes them on.
- **Off in one step:** `--cache-slices none`, which starts Varnish again like the first step. Readers go back to ranges.
  `--no-offer-slices` takes back the offer alone. Neither reaches copies that browsers have.
- A command that was interrupted can be run again or taken back. `foliwake docker status` shows what is set, and
  whether Varnish has memory for slices now (`yes`, `no` or `not known`).
- Requests with a cookie pass by Varnish, so a site whose pages set cookies gets no slices from it.
- **`FOLIWAKE_SLICES` in your own lines of `.env`** goes on working, for example for a cache of your own. Write the value
  itself there: `docker` commands do not pass `FOLIWAKE_SLICES` on from your shell. The flags above, those that switch
  off too, change nothing while the line is there and name its number. Remove the line first.
- Slices need an engine image from 17 December 2026 or later. An older one does not know them: the instance runs
  without them, whatever its settings say, and with them again after an update to a newer one. Images built from a
  commit of 16 December may refuse to start with slices on; switch them off before you go back to one.
- With slices on, a version of this package from before them refuses the instance's settings. Switch slices off before
  going back to one.

### Back up an instance and bring it back

```sh
foliwake docker backup                                       # the server keeps running
foliwake docker backup --include /etc/caddy/Caddyfile        # with a file of this computer
foliwake docker restore --from foliwake-<time>.tar.gz        # on a new computer: data and settings
foliwake docker compare                                      # each site against its bucket; changes nothing
foliwake docker start
```

`backup` writes one archive: the data volume, the instance's `.env` and `compose.yaml`, the files that `--include`
names, and which image ran, with its digest. That is all a lost instance needs, but for a bucket on S3 or R2: back that
up with your provider. The archive holds the server's secrets, among them the storage keys. It is private (0600) and
**not encrypted**. By default it goes to `~/.config/foliwake/docker/<name>/backups/`, on the same computer: keep a copy
elsewhere, or [send it encrypted to a bucket](#keep-encrypted-copies-in-a-bucket). `docker remove` leaves that folder
where it is.

- The instance's own engine makes the archive. An image from before this archives the data alone, and so does any image
  when the settings are not on this computer. That backup is written, and the command says that the settings are not in
  it and exits 1, so that a nightly job fails. With `--include` it is refused and nothing is written. The backup that
  `docker update` makes by itself does not stop the update for this.
- An included file is mounted read-only into the helper container, so `--include` needs the Docker engine of this
  computer. A database that is in use is refused: include a finished dump of it.
- The archive is first written inside Docker, which needs room for it too. Whether it fits into its folder here is
  checked before it is copied.

`restore` never starts a server, and refuses while one runs. It reads a private copy of the archive, made first in the
settings folder: a large archive needs room there, unless the file system can share the bytes.

- **Where nothing of the instance is** the archive is enough: its name, a new data volume, and the settings come from
  it. Included files go into `include/host/` of the settings folder. Then check `.env`, compare, and start. A restore
  that fails or is stopped with Ctrl-C removes what it made; when Docker refuses that, it names what is left.
- **Into an instance that is here** only the data is restored, and the present settings stay. `--replace` puts the
  backup in the place of the present data, after the engine has checked the whole archive; it asks for the name of the
  instance, or needs `--yes` without a terminal. To take the settings of the archive too, remove the instance with its
  data first (`docker remove <name> --delete-data`; the backups stay), then restore.
- The image that the backup is of does the restore, by its digest, when it is one of `ghcr.io/foliwake/foliwake` or the
  one this instance runs. Any other image has to be named: `--image <image>`, the one that made the backup or a newer
  one. A newer one is also needed when the image of the backup is too old for such archives, as after a backup that
  `docker update` made while it left an older image.
- `--replace` with an older engine is refused: it would delete the present data before it has checked the backup. Name a
  newer image with `--image`.
- A restored `.env` names the exact image that ran, so that `docker start` starts the same version. The command prints
  how to follow releases again. When the image that ran is not one of `ghcr.io/foliwake/foliwake`, `.env` names the one
  given with `--image` instead, unless that is the one that ran. The `compose.yaml` is made again from the template, as
  every `docker update` does.
- Archives of the data alone are restored into an instance that was installed.

`docker update` makes a backup of the whole instance before it writes the new settings, so the archive has the settings
and the image that ran. When the image that ran is too old for it, the new image makes the archive.

### Keep encrypted copies in a bucket

An archive on the server is lost with the server. Set up a bucket once, and a timer sends an encrypted copy every night:

```sh
foliwake docker backup-setup                          # asks for the bucket, its key and the public keys; tries them
foliwake docker backup --to-remote --keep-local 7     # archive, encrypt, upload, read back
foliwake docker backup-status                         # exit code 1: no good copy, or older than 30 hours
foliwake docker backup-timer                          # prints a systemd timer and a cron line; installs nothing
```

On a new computer with Docker, `backup.env` and the file of one private key are enough:

```sh
foliwake docker restore --from-remote ./backup.env --identity ./backup-key-1.txt
```

This needs a Foliwake image whose engine knows encrypted copies; an older one is refused, before anything is made. The
[guide of the engine](https://docs.foliwake.org/guide/docker-installation#backup-bucket) tells how to make the bucket,
its lock and the rules that remove old copies: no command here ever deletes a copy.

**The keys.** The copies are encrypted with [age](https://age-encryption.org) for public keys. Make two pairs on another
computer, one of your own whose Docker runs on it; `backup-setup` prints how, with `--log-driver none`, so that Docker
does not log the private key. A private key must never be on the server that is backed up, and no command here makes,
asks for or takes one there. Whoever has a private key can read every copy. When all are lost, nobody can.

**`backup-setup`** keeps its answers in `~/.config/foliwake/docker/<name>/backup.env` (0600), apart from the `.env` of
the server, and no archive takes that file along. Keep a copy of it with your private keys. It leaves small objects in
the bucket and tells what it could not find out, such as whether old copies are locked. Without a terminal it reads the
variables that the file has: `FOLIWAKE_BACKUP_ENDPOINT`, `_REGION`, `_BUCKET`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`,
`_RECIPIENTS` (public keys, with commas) and `_INSTANCE` (the name of this server in the bucket; another one for each
server that uses it). Run it again to change something: only settings that work are saved. Of others nothing is kept,
and a `backup.env` that was there stays as it was. A private key in any of the values is refused before it is shown,
written or sent anywhere.

**`backup --to-remote`** makes the same archive as `backup`, always of the whole instance, then sends it. Exit code 0
means that a new copy was uploaded, read back and recorded. 1: something failed, and the message tells whether there is
a good copy all the same, as when only the one of the month is missing. 2: it was refused and nothing was made: not set
up, an older image, settings that are not here, or another command that works on the instance. The archives stay on this
computer. With `--keep-local <n>` only the newest `n` whose copy was verified stay; older ones are deleted once the new
copy is good. The archive of a run that failed is never deleted by itself, also when its copy may be good and only a
record or the copy of the month is missing: each run says how many such archives there are, with their size. An archive
of a plain `backup` or of `docker update` is never deleted, nor one with an `--out`. The archive is copied into Docker
to be sent, which needs room for it there. Other commands cannot change the instance until the copy was read back.

**`backup-status`** tells what this computer knows. `--bucket` asks the bucket whether the copy is still there, and
`--max-age <hours>` sets another limit. `docker status` has a line about it too.

**`backup-timer`** pins the Docker engine that is in use now, by its address, so a later `docker context use` does not
change what is backed up. An engine that is reached with TLS settings is refused, because the address alone does not
lead there. After a night when the computer was off or asleep, systemd catches up; cron leaves that night out.

**`restore --from-remote`** fetches the last good copy that the bucket records, or the one that `--copy <name>` names,
and goes on as a restore of a file, with the same rules for `--replace` and `--image`. When the bucket has no such
record, it takes the newest copy by its name and says so; with `--replace --yes` it then refuses until `--copy` names it
by its full name (`latest` is no name). An instance that you name is looked at before the download; otherwise the
archive says which one it is of. It fetches with `ghcr.io/foliwake/foliwake:main`, or the image of `--image`. Only the
program `age` in a helper container reads the private key, by a read-only mount, so the Docker engine has to be the one
of this computer. The decrypted archive is private and is deleted at the end. Restored settings do not have
`backup.env`: run `backup-setup` when the server is to be backed up from there.

`docker remove` leaves `backup.env` and names it. On Windows itself these commands refuse, because `backup.env` could
not be kept private there: use them in WSL.

**One command at a time.** `update`, `backup`, `backup-setup`, `restore`, `configure`, `remove`, `compare`, `start`,
`restart`, and the part of `install` that writes, exclude each other for one instance: a second one is refused at once
and names the first. The lock ends with the process that holds it, also when that is killed. It covers one settings
folder on one computer. It does **not** cover another computer, another user or another `FOLIWAKE_CONFIG_DIR` that
manages the same Docker engine, nor `docker stop`, nor Docker used by hand. There only the engine's own locks are left:
one backup or restore of the data at a time, and no start of a server while a restore writes. A server that started just
before is not seen. Manage an instance from one place.

A command that was killed with `kill -9`, or whose output was cut off (`… | head -1`), cannot clean up. Its helper
container, `<name>-data-<8 characters>` (`foliwake-fetch-data-…` of a fetched copy), and its private folder `.restore-<6
characters>` beside the settings folders may hold an archive with the secrets or the key of a bucket. Remove the
container with `docker rm -f -v <container>`, and the folder by hand.

## dev

Without the engine on this computer, `foliwake dev` runs the engine's own `dev` in a throwaway container of the
Foliwake image: the image of the Docker instance this folder is linked to (or of the only one; `--image` names
another, the default is `ghcr.io/foliwake/foliwake:main`). The folder is mounted at the same path, the port
(`--port`, default 3000) is published on 127.0.0.1 only, the container runs as you, gets none of your environment
and is removed when you press Ctrl+C. `--watch`, `--watch-polling`, `--config`, `--site` and `--content` are passed
to it. A configuration that names credentials or other hosts needs `foliwake config trust`, which only the engine
has; the configuration `foliwake create` writes needs none.

## dev --remote

```sh
foliwake dev --remote --watch          # in the frontend checkout: preview content, this checkout's code
foliwake dev --remote live --port 3001
foliwake dev --remote-url https://preview.foliwake.example --remote-auth-user owner --remote-auth-env PREVIEW_PASSWORD
```

A local server on `http://127.0.0.1:3000/` shows the pages of the deployed preview (or, only when named, live)
site with the `components/`, `scripts/` and `styles/` of the folder it runs in. The endpoints come from the
secret-free `foliwake.remote.json` of the checkout (`--remote-config` names another file) or from
`--remote-url`; a Basic password is read from the environment variable the file or `--remote-auth-env`
names, at start, and is never printed. That variable is one of the site's own: Foliwake's own variables, such
as `FOLIWAKE_TOKEN`, are refused before anything is read or sent. Each page is fetched when the browser asks
for it: only its `<main>`, `<title>`, description and language are kept and wrapped in a local page shell
with the import map of the block kit (`@foliwake/block-kit`, served from this package's installed copy).
Deployed JavaScript and CSS are never loaded. With `--watch`, open pages reload after a change to the local code and
show the problems the platform's checks (`@foliwake/site-check`) find in it.

The files of the pages come from the deployed site too:

- **Pictures** are sent whole, up to 32 MiB each. Byte ranges are not answered.
- **Other files that pages link** (recordings, videos, data files, indexed files, downloads) are passed on as they come,
  whatever their size, with the one byte range a player or a reader asks for. An answer that does not fit the request is
  refused, and the terminal says why.

## Inside the engine

The Foliwake engine (its checkout or Docker image) is the same `foliwake` command with this package as an oclif
plugin: it registers its local runtime with `registerLocalRuntime()` from `@foliwake/cli/local-runtime` before
oclif loads the commands. Then the same commands also run on that computer: `--server`, then `--config`, then
`FOLIWAKE_CONFIG` unless `FOLIWAKE_SERVER` is set, then `.foliwake/connection.json`, then `FOLIWAKE_SERVER`, then
`./foliwake.config.json`, then the default server, else the local configuration. An explicit `FOLIWAKE_SERVER`
thus reaches its server even where `FOLIWAKE_CONFIG` is set for the engine's own commands (its Docker image). `--config` and `--content` are shown and work, the engine
serves `dev` (local content, and `--remote` with its block catalog), `operation recover --break-lock` removes a
local state lock, and `--timings` reports the engine's phase timings. The hook is for the engine; its shape may
change with it.

## Pictures

`foliwake asset` gives a picture (a still jpg, png, webp, gif, avif or svg) a name in the site's media catalog, with
versions.
[Files of any other type](#files-of-any-type) can have one too:

```sh
foliwake asset ls --query "left arm"                      # is it there already?
foliwake asset add content/signs/left-arm.png --alt "A driver signals a left turn"   # signs/left-arm
foliwake asset usage signs/left-arm                       # which pages use it
foliwake asset check                                      # does every asset: name of my pages lead to something?
foliwake asset unused                                     # which items does no checked page name?
foliwake asset add retouched.png --as signs/left-arm --update                        # its version 2
foliwake asset mv signs/left-arm maneuvers/left-arm       # the old name still finds it
foliwake asset tag maneuvers/left-arm signals --remove draft
foliwake asset show maneuvers/left-arm
foliwake asset trash signs/old-map                        # out of the lists; nothing is removed
foliwake asset restore signs/old-map                      # and back
foliwake asset add drawings --as signs                    # every picture of a folder: signs/…
foliwake asset push --images                              # every picture of content/
```

- Without `--as` the name is the path below `content/` without the extension, in small letters: accents go, and other
  characters become `-` (`Signs/Left arm (final).png` is `signs/left-arm-final`). A picture elsewhere needs `--as`.
- A folder stands for every picture in it: `add content/signs`, or `add drawings --as signs` for one elsewhere in the
  project, whose names then begin with `signs/`. Hidden files and links are passed over, other files left alone.
  `--tag`, `--update` and `--allow-duplicate` hold for all of them, `--title` and `--alt` for one file only.
- A server takes some 60 new files a minute from one account. The command waits for it and goes on by itself, so a folder
  of 300 takes about four minutes. Stopped and run again, it sends only what is not there yet.
  Two commands at once do not know of each other: together they are no faster, and one of them may give up with
  `RATE_LIMITED`. Run it again.
- Nothing is written in the project. The bytes are sent only when the server does not have them.
- The server is asked for the bytes also when the item shows this file already. When its storage has lost them, `add`
  and `push --images` send them again and say so (`storedAgain` in the row of `--json`); the item stays as it is. When
  the server does not say in the end that it has the file, for example because it refuses it now, the command says why
  and exits 1. A server that is too old to be asked is taken at its word. `asset send` and `asset import` do not ask
  this for a file that is there already: run `asset add` for it.
- The same picture under the same name again changes nothing. Another picture under a name that is there is refused
  without `--update`: the catalog does not know which file an item came from. A picture that another item shows is
  not made a second item, but refused with the name of that item, unless `--allow-duplicate` is given. That holds for new
  items only: with `--update` a version may show the same picture as another item. A number is never added to a name.
- A new version changes every page that uses the picture. When more than one page does, or the site's header or footer,
  `--update` names them and asks in a terminal. Without one it is refused, before a byte is sent; `--all-pages` replaces the
  picture all the same. To change one page only, add the file under a new name and use that name on the page. When the
  server cannot say which pages show the picture, that is asked and refused in the same way.
- With `--update`, the `--title`, `--alt` and `--tag` given replace those of the item, also when the picture is the same.
  Without it they are for a new item only: when the picture is there already with other words, the command says which it
  did not change and prints the one that does (`notSet` in the row of `--json`).
- Files whose paths give one name are never made versions of one item: `push --images` refuses them with all their paths
  and goes on with the others, `add` refuses the command.
- A change whose answer was lost is sent again with the same request id, so it is applied once. When no answer comes at
  all, the command says that the change may have been saved and prints the request id. Ask `foliwake asset request <id>`
  first, and run the command again only when the change is not saved: a second run is a new request. When the server
  confirmed the change and could not say what it left, the command says that it is saved. When a later try is refused for a
  reason that may be true only since, for example that a page shows the picture now, the earlier one may still be saved: the
  command asks the catalog for the request, and says that it is not known when the catalog has no record of it.
- `--update` with texts is two changes, the version and then the texts. When the second fails, the command says that the
  first is saved, and names the texts that are not set.
- `add`, `show` and `restore` print the Markdown that names the item: `![…](asset:signs/left-arm)` shows a picture,
  `[Engine manual](asset:manuals/engine)` links any other file. It is for the pages of a server whose engine reads
  `asset:`.
- The server needs a Foliwake engine with a media catalog, and your role must allow it (admin, developer or author; no
  CI key).

`foliwake asset trash <name>` puts an item in the trash, and `foliwake asset restore <name>` takes it out.

- The server refuses while a page of the live site or the preview shows the picture, and names the pages. Take it off
  them, preview and publish, then run the command again. `asset usage` counts all pages and names up to 200.
- Nothing is removed: the picture keeps its names, texts and versions, and pages that went live earlier go on working, also
  after a rollback. The trash is not emptied, by hand or by time.
- A page that names a picture in the trash is an error of a sync, a preview and `page check`, which gives the command that
  restores it. The server does not know the working files here: when the Foliwake engine is on this computer, `asset trash`
  lists those that still name the picture.
- Its names stay taken: `add`, `push --images`, `mv` and `import` refuse them and say why. `mv`, `tag` and `add --update` of the
  picture itself are refused until it is restored.
- `asset ls` and `asset export` leave the trash out. `asset ls --trash` lists it, the last picture put there first.
- The command that restores is printed with the site and the server it is for, so it can be run in any folder.
- A second run of either command says that it is done already. The server needs a Foliwake engine with a trash; an older
  one is named as such.

`foliwake asset usage <name>` tells where a picture is used, each page counted once: on the live site and in the
preview, as the server says, and in the working files of the project here, with file and line. The working files count
before they are previewed, also where they use a former name or `~<id>`. Only the Foliwake engine reads them, so the
command must run as the engine's own `foliwake` in the project folder; `--config` names another project, `--content` a
folder of pages. When the project that the engine reads is not linked to the site that is asked, its uses are told as
not proven to be of the site: they stop a replacement as any other use, and that there are none proves nothing. The
answer says what was not looked at: no engine, no project, a source whose pages are not files here, a page that cannot
be read. It exits 1 when the catalog does not have the name, the server gave no answer or the project could not be read.

With `--json` it answers `{ name, item, pages, complete, site, working }`. `pages` is the count; `complete: false` means
that there may be more. `item` is `{ id, path, kind, aliases, current, state }` or null. `site` is
`{ state: "told", live, preview, total, pages }` (at most 200 pages are named, `total` counts all),
`{ state: "unknown-name" }` or `{ state: "untold", problem, code? }`. `working` is
`{ state: "read", looked, uses: [{ file, line, as, page: { id, path } }], unread, elsewhere, unproven }` or
`{ state: "unread", reason, why }` with the reason `no-engine`, `older-engine`, `no-project` or
`failed`. `unproven` is null, or `{ reason, why }` for files that are not proven to be of the site, with the reason
`other-site`, `no-link`, or why the project is not known. A picture that `--update` did not replace is a row of `failed`
with the code `PICTURE_SHARED` or `PICTURE_USE_UNKNOWN` and this answer as `usage`.

### Check the names on your pages

`foliwake asset check` reads the pages of the project here and asks the media catalog of the site about every `asset:`
name in them:

```sh
foliwake asset check                                      # before a preview
foliwake asset check --json                               # every place, for a script
```

- A wrong name is one entry with its places: the first five as `file:line`, all of them with `--json`. It may be
  unknown, in the trash, of a kind that its place does not take, or no name at all. Errors come first, then warnings,
  then former names with the present one. The rules and the words are those of the Foliwake engine on this computer,
  which has to run the command.
- It reads the files here in a linked folder too, where `page check` checks the copy on the server. A name that only a
  draft here has is a problem, since a preview refuses it.
- What was not checked is told apart: a page with another error (the printed `page check` command tells those in full),
  nobody to ask, a folder of another site, a source whose pages are not files here.
- The last line is the verdict. Exit 0: everything was checked and nothing is wrong; warnings and former names alone are
  0. Exit 1: a problem, or something that could not be checked, also when there is no page here. Exit 2: a wrong call.

With `--json` it answers
`{ site, server, complete, state: "read", pages, references, catalog, problems, former, unread, elsewhere }`. A row of
`problems` is `{ code, severity, name, message, fix, places: [{ file, line, column, component, field }] }`, one of
`former` `{ name, path, places }`. `catalog.state` is `answered`, `unanswered` (with `why` and `fix`), `other-site` or
`not-asked` (the pages have no name). When no working file was read it is
`{ site, server, complete: false, state: "unread", reason, why }`, with the reasons of `asset usage`.

### Items that no checked page names

`foliwake asset unused` lists the items that stand on no page of the live site and the preview, as the server says, and
that no page of the project here names, also not by a former name or `~<id>`:

```sh
foliwake asset unused                                     # the largest first
foliwake asset unused --folder signs --type image
```

- **It is no list of items that may be deleted.** It says which pages were checked. It does not look at data fields,
  collection and model files, narration files, the code of the site, branch previews, sources that were never previewed,
  drafts of other people and former releases, which a rollback brings back. `asset usage <name>` tells more about one
  item.
- Items whose current version is of the last seven days stand apart as new: their page may not be previewed yet.
- The largest item comes first, by its current version. The sizes are those of the current versions, not the space that
  the items take.
- An answer of the server that is not whole or contradicts itself is a failure, never a list. So is a name
  that means another item, or none, a moment after the list: run the command again.
- When a release cannot be read, or the site has no page yet, there is no list. When the working files here were not
  read (no engine, no project, a page with an error), or are of a project that is linked to another site or to none, the
  list is told as not sure; what such files name is left out all the same. More than 5,000 items are cut: narrow the
  question with `--folder`, `--type` or `--tag`. All of these are exit 1.
- Exit 0 means that the pages were read, whatever the list holds. The server needs a Foliwake engine that can tell this;
  an older one is named as such.

With `--json` it answers
`{ site, server, complete, total, namedHere, bytes, candidates, checked, notChecked, safeToDelete: false }`. A candidate
is `{ id, path, kind, title, original, current: { n, bytes, at }, isNew }`. `total` counts the items on no page of the
site (null when nobody knows), `namedHere` those of them that the working files name, `bytes` the current versions of
the candidates. `checked` has `live` and `preview` as `{ state, release, pages }` (`read`, `none` or `unread`), and
`working` as `{ state: "read", pages, unknownNames, unread, elsewhere, unproven }` or
`{ state: "unread", reason, why }`, with the reasons of `asset usage`. `unknownNames` are names in the working files
that lead to no item.

### What the picture commands answer

With `--json`, `add` answers `{ added: [{ file, id, path, kind, version, sha256, bytes, created, outcome, sent, reference }],
failed? }`, `ls` `{ items }`, `request` `{ request, state, reason }`, `show` and `restore` the item with its
`reference`, `mv`, `tag` and `trash` the item, and `push --images` adds
`pictures: { added, failed, problems }` to the answer of `push`. A row of `failed` has `file`, `problem`, `code` and `sent`;
`changed` is what a first step saved before a second one failed, `notSet` the texts that are not set or not known to be,
and `outcome` with `request` a change without its answer: `"saved"`, or `"unknown"` when it may have been saved.

### Files of any type

With `--as`, `asset add` puts any file into the media catalog: a manual, a recording, an archive, up to 5 GB.

```sh
foliwake asset add manual.pdf --as manuals/engine --title "Engine manual"
foliwake asset add manual-2.pdf --as manuals/engine --update      # its version 2
foliwake asset add interview.mp3 --as recordings/interview
foliwake asset add turn.mp4 --as video/turn                       # on a site that allows videos
foliwake asset ls --type file                                     # image, audio, video, text, geojson, indexed or file
foliwake asset fetch --item manuals/engine                        # engine.pdf: here, and in the cache of this computer
```

Pages link such a file by its name: `[Engine manual](asset:manuals/engine)`, which `add` and `show` print with the title
of the item. An older Foliwake engine links pictures only, and refuses the page at a sync or a preview; there, use a
[pointer](#large-files) for a data file that a page needs.

The extension decides what a file becomes; the command never looks at its bytes to guess:

| File | Item | Checked by the server |
| --- | --- | --- |
| `.jpg`, `.png`, `.webp`, `.gif`, `.avif`, `.svg` | `image` | yes |
| `.mp3` | `audio` | yes |
| `.mp4` | `video`, on a site that [allows videos](#videos) | yes |
| `.csv`, `.json`, `.txt` | `text` | yes |
| `.geojson` | `geojson` | yes |
| `.fwix` | `indexed` | yes |
| any other, or none | `file`: only downloaded, never shown or run by opening its address | no |

- Without `--as`, a data file gets a pointer, as before, and a file of another type is refused.
- A file that fails the check of its type, or is over the limit of the site for it, is refused and stored under no name.
  `--as-file` keeps it as it is, as a download that nobody checks; the refusal says so when that would help.
- All versions of an item are of one kind: a PDF cannot replace a recording. Which pages show an item is asked before
  `--update`, whatever its kind.
- `--alt` is for pictures; give another file a `--title`.
- Files are read, hashed and sent in pieces. One larger than a part (the server decides, 16 MiB) goes in parts, and after a
  stop the same command sends what the server does not have. A server keeps an unfinished upload for 7 days
  at most. Parts that wait on its own disk (every part where the storage is a local folder, and those of pictures and data
  files that it checks whole) are lost when it restarts: then the upload begins again. A server older than these uploads
  gets a picture whole each time.
- A file that changes while the command works on it is not used: what was read is compared with the state of the file (size,
  timestamps, inode) before and after each read, so none of the new bytes are sent and no item is given the old ones. Where
  the timestamps of a file system cannot tell, the file is read once more after it was sent. A busy server or storage is waited for, up to 30 minutes at a time. When the server
  says that its own disk is full (`FILE_SCRATCH_FULL`), its operator has to make room.
- `asset fetch --item <name>` downloads the current file, compares its SHA-256 and writes it into the folder you are in,
  under the last part of its name and its own extension, or to `--to <file>` inside that folder. It never writes over
  another file. `--json` answers `{ item, kind, version, sha256, bytes, file, written }`.
- It puts the file into the [cache](#large-files) of this computer too. There a `foliwake dev` that sends the linked
  files of the catalog finds it: that command does not download a file over 200 MB by itself, and names this one. When
  the file is in the cache or in your folder already, nothing is downloaded; `written` is false when it was in the
  folder.
  Both places hold a file of their own, so an edit of yours never reaches the cache. Where the file system can clone
  files (APFS, Btrfs, XFS with reflinks) the second one takes no room; elsewhere it is a full copy, and you may delete
  the one in your folder. A download that broke off starts again from its beginning.
- The server needs a Foliwake engine that takes such files. An older one is named as such; pictures go on working with it.
  `asset send` and `asset push --images` are for pictures only.

#### SVG pictures

An `.svg` file is a picture: `![A stop sign](asset:signs/stop)` shows it, sharp in every size. It is also a document
that could run or load something, so it is checked on this computer before a byte is sent, and again by the server:

```sh
foliwake asset add drawings --as signs
# Error: drawings/stop.svg: CONTENT_DATA_INVALID: The file cannot be a picture: it has a script (line 12). Export …
# Nothing was sent: 1 of 300 files are refused. …
```

- Refused is a file with a script, an animation, a link or an address outside the file, a part of a web page
  (`foreignObject`) or entities of its own; one that is not well-formed XML in UTF-8 (`.svgz` is compressed), that says
  no size (`viewBox`, or `width` and `height`), or that is over 5 MB. The line is told where one place is in the way.
- `asset add` of several files or of a folder names every refused file at once and sends nothing. So it does with a
  broken video, an empty file, one that cannot be read, a name that is too long, and two files whose names lead to one
  item. `push --images` names them and sends the others. `import` has them in its plan, and imports nothing as long as a
  file of the folder is refused, missing or another one. A draft that is refused is `invalid`, so no list with it is sent.
- The file is never changed: what the drawing program wrote into it, such as names of layers, stays readable in public.
- **An older server** does not know SVG pictures, and the commands say to update it. `add` of several files and `send`
  then send nothing; `push --images` and `import` leave the SVG pictures out and send the others. None makes a download of
  one by itself; `--as-file` does. Update every Foliwake engine of the site before the first SVG picture: an older one
  cannot read the catalog after that, also when a PNG replaced it, and that cannot be undone.
- **An older command line** (up to 0.34) adds an `.svg` as a download, and does not export or import a catalog that has
  an SVG picture: it stops with `item 1 has no usable "kind"`. Nothing is lost; update the command.
- An `.svg` that was added as a download stays one. To show it, add it under another name.

#### Videos

An `.mp4` file with `--as` is a video: pages link it, and code of the site can make a player of the link. The site has
to allow videos first. An older Foliwake engine cannot read a media catalog that has one, and that cannot be undone
for the site, so do it in this order:

1. Update every Foliwake engine that writes the site.
2. Add `video` to the kinds that the site allows. `foliwake site show` prints the list and its revision. The command
   replaces the list, so name the others too: `foliwake site set --expect 7 files.allow '["text","video"]'`.
3. `foliwake asset add turn.mp4 --as video/turn`

- On a site that does not allow videos the file is refused, with the command of step 2 for this site when your sign-in
  may read its settings. It never becomes a download by itself: `--as-file` makes it one, on every site.
- A server older than videos is named as that. There, `--as-file` is the way that works.
- An `.mp4` file that was added before there were videos is a download and stays one. Its new version needs `--as-file`;
  to have it played, add it as a video under another name.
- Before a byte is sent, the structure of the file is checked on this computer, by the headers of its parts: a file that
  was cut off, or that is no MP4 file, is refused without being read whole or sent, whatever its size. The server checks
  it again. Neither says whether a browser can play it.
- `asset add` notes, and sends the file all the same, when the index stands after the pictures, so that the video starts
  late (with the `ffmpeg` command that moves it), and when the pictures are not H.264, which some browsers do not play.

### Drafts of pictures

A picture saved as `.foliwake/drafts/signs/left-arm.png` is a draft of `asset:signs/left-arm`: `foliwake dev` shows it,
with an engine that knows drafts, before it is in the media catalog. `foliwake asset drafts` compares the folder with the
catalog and prints the command that sends a draft, and the one for all when there are several:

```sh
foliwake asset drafts
# .foliwake/drafts/signs/left-arm.png: different
#   asset:signs/left-arm: the current version is 3
#   foliwake asset add .foliwake/drafts/signs/left-arm.png --as signs/left-arm --update
```

| State | Meaning |
| --- | --- |
| `new` | the catalog has no such name |
| `different` | the item has this picture in no version |
| `matches` | it is the current version, or an earlier one, which is restored in the catalog and not by a draft |
| `not-verified` | no answer, no link or no sign-in, or the server does not tell all versions of the item |
| `invalid` | the file cannot be a draft; the text says why |

- It exits 1 unless every draft matches. It sends and removes nothing. A match says that the catalog has a record of the
  same picture; it does not check that the stored file can be read, so keep your own copy of an original.
- The name is the path below the folder without the extension, exactly as the catalog has it. Another spelling
  (`Left arm.png`), two files of one name, a former name of an item, a format no page shows, an SVG that is
  [refused](#svg-pictures), an empty file, one over 64 MB and a link are invalid. Hidden files and files that are no
  pictures (`.txt`, `.psd`) are passed over.
- Pictures of pixels are not decoded: a broken or animated one is found by `foliwake dev` and refused when it is
  uploaded.
- After a preview, and before `foliwake publish` begins, one line on stderr says how many drafts are not in the catalog as
  here, or not verified. It stops nothing, and does not look at which pages use them.
- New projects ignore `.foliwake/` in Git. A draft that is committed all the same goes wherever the Git history goes, also
  to the server with the code.

`asset drafts --json` answers `{ drafts: [{ name, file, state, says, version?, command }], left?, error? }`: `version` is
the one that matches, `command` is `null` when there is nothing to send or it has characters a terminal is not given,
`left` has the `folder` and the `files` of pictures that are left in the usual folder (below), and `error` says why the
catalog gave no answer.

**Another folder.** A site in `foliwake.config.json` can name the folder of its drafts, relative to the file or
absolute:

```json
{ "code": { "root": "." }, "draftPicturesDir": "../content/.foliwake/drafts", "sources": [] }
```

- Only a Foliwake engine on this computer reads the setting. Without one, or with an older one, `asset drafts` and the
  reminders say that the folder was not looked at. `foliwake dev` in Docker sees nothing outside the folder it runs in.
- The project is the one `foliwake dev` takes: `--config`, then `FOLIWAKE_CONFIG`, then the file in this folder. When its
  code is in another folder and neither `--site` nor `--server` is given, the site is that of the link there. The printed
  commands name what they need to run in the folder you are in.
- `asset add` refuses a file outside the folder it runs in. The one exception is a picture in the drafts folder of the
  project, reached by no link; a hidden file and a data file there are refused too.
- Pictures left in `.foliwake/drafts` of the code are named with their paths. Nothing shows or moves them.
- `foliwake connect` and `site create` pass over the setting: it is of the computer, not of the site on the server.

### Send several drafts together

`asset send` sends a set of drafts that a person looked at once, and nothing else. It works in two steps:

```sh
foliwake asset send --save batch.json        # every draft that is new or different; or name them: signs/stop signs/arm
foliwake asset send --list batch.json        # checks the list, shows the plan, asks, sends
```

The first step sends nothing. It shows what each draft would do and writes the list, a new JSON file
(`foliwake-picture-batch/1`) that only you can read. `asset review` below makes the same list in your browser. Remove
the entries you do not approve. A new picture has `title`, `alt` and `tags` to fill in: `alt` is one text or one for
each language (`{ "en": "…", "de": "…" }`), and `""` for a decorative picture. A picture that replaces another one has
no words: those of the item stay, and `asset tag` and `asset add --update` change them.

The second step looks at everything again. When one picture is not as the list says, nothing at all is sent, and each
refusal is named:

- the draft is gone, or its file is another one than was listed;
- the name was taken, replaced, renamed, edited or put in the trash since;
- the site has the picture of a new entry already, or the list has it twice (`asset add --allow-duplicate` is for that);
- a page or a working file uses the picture and is not in the list, a listed page shows it in another channel or became a
  header or footer since, or a listed working file is another page now;
- the title, an alt text or a tag of a new picture is one that the server does not take: the text says which and why;
- not every page is known, now or when the list was made. `--all-pages` sends it all the same. Only the Foliwake engine
  reads the working files, so without it each replacement needs the flag.

A picture that the catalog shows under its name already is fine: nothing is sent for it. Its draft must still be there as
listed, so keep the drafts until the whole list is sent. Run both steps in the same folder: the list has the paths of
working files as they are from there.

In a script there is nobody to ask. `--dry-run` only checks and prints the SHA-256 of the list, and `--approved` takes it:

```sh
foliwake asset send --list batch.json --dry-run
foliwake asset send --list batch.json --approved 6c08251933e28cb0a5fa42e998873f285be08e8cb78d05da0e98c168d2085aee
```

So the list that was looked at is the list that is sent. This guards against a list that changed by mistake. It is no
protection from somebody who may run commands here: they can compute the number too.

- Each picture is one request that holds only while the catalog is as listed, and its file is read and compared once more
  right before. Nothing that somebody else did meanwhile is overwritten.
- The pages are looked at before the sending. A page may begin to use a picture after that, and the catalog cannot prevent it.
- One picture that fails does not undo the others. After a failure or a stop, the same command sends what is left.
- In the end the catalog is asked what it shows. Each picture is `done`, `there` (there already, or there although no answer
  said so), `failed`, `not-tried` or `not-confirmed`: nobody said that the change is saved, or the catalog does not show the
  picture now. The command exits 1 unless the catalog shows every picture of the list under its name. When it cannot be
  asked, `done` is what the server answered to the request, and the text says that it is not confirmed.
- When somebody else added the same picture under the name meanwhile, their words stay, and a note says which differ.
- Drafts stay in their folder, and no page is published.

`asset send --json` answers `{ site, server, list, items }`, with `passedOver` for `--save` (drafts that are not in the list
since they are invalid or not verified) and `digest` and `dryRun` for `--list`. An item has `name`, `state` (`new`, `replace`,
`there`, `refused`), `why?`, `notes`, `usage?` (as `asset usage --json` has it), and when something was sent `outcome`,
`confirmed` (whether the catalog was seen to show the picture in the end), `sent?` and `error?`. `lastLookError` says why the
catalog could not be asked in the end. `list` is `null` when no draft was to be listed; `--save` exits 1 then, and when a
listed picture is refused.

### Review drafts in your browser

`asset review` opens a page on this computer with the drafts that `asset send` would list, each beside the version it
replaces. You choose; the page writes the list and shows the command that sends it. The page itself sends nothing.

```sh
foliwake asset review                                  # every draft that is new or different
foliwake asset review signs/stop signs/arm             # only these
foliwake asset send --list batch.json --approved <the SHA-256 that the page and the terminal show>
```

- The overview has a card for each draft: new, a replacement, or one that cannot be sent, with the reason. *Start looking*
  opens the first one large. A decision leads on to the next undecided one.

| Key | |
| --- | --- |
| `C`, `X` | choose, leave out; the same key again on a decided draft takes the decision back |
| `U` | undo the last decision |
| `←`, `→` | the draft before, the next one |
| `Z` | the actual pixels, at the same place on both sides |
| `Esc` | the overview |

- A draft can be chosen once it was on your screen together with what it replaces, large or on its card. When its file,
  the replaced version or the pages change meanwhile, the decision is gone, and the draft is marked as changed. The page
  notices changed files by itself. The catalog and the pages are asked again when you finish, once more right before the
  list is written, and when you press *Read everything again*.
- A picture that several pages use, or a header or footer, is asked for once more. When not every page is known, the
  last step asks for a consent of its own, and only then the command has `--all-pages`.
- A new picture gets its title, alt text and tags on the page. The words of a replaced one stay and are only shown.
- The last step checks what was chosen and says what cannot be sent together. When something is not as you saw it, no
  list is written, and the draft waits for another look.
- The list is a new file, `batch.json` or what `--out` names, in the format of `asset send --save`, and only you can
  read it. Run the command in the same folder.
- The SHA-256 is that of the bytes of the list. It says which list is meant. It is no proof of who approved it: whoever
  may run commands here can compute it too.

The page is served on `127.0.0.1` only, so it cannot be opened from a phone or another computer, nor from outside a
container. The address in the terminal works once and lets that browser in; `--no-open` only prints it. When another
browser asks, the terminal prints a new address. Decisions are kept while the command runs, also when the page is loaded
again. A second window shows the same. A change that was made on an older state is left undone, and the page says so;
when two windows give one picture other words, you choose which ones stay. The command ends when the list is written,
with Ctrl-C, five minutes after the page was closed, or when nobody opened it for half an hour. It exits 1 when no list
was written.

Only pictures can be drafts, so recordings and other files are not shown here: `asset add` sends them.

`asset review --json` answers `{ site, server, list, digest?, command?, pictures? }`: `list` is `null` when none was
written, and `command` is `null` when it has characters a terminal is not given.

### Export and import

`foliwake asset export` copies the files of the media catalog, of every kind, into a new folder: a backup outside the server,
or the way to another site. `foliwake asset import` adds them to a site under the same names, which its pages use
(`asset:photos/bread`).

```sh
foliwake asset export ../media-2026-12-27
foliwake asset import ../media-2026-12-27 --site new-site --dry-run   # what would happen
foliwake asset import ../media-2026-12-27 --site new-site
```

**Export** takes the current version of every item that is not in the trash.

- The folder must not exist. The work is done in `<folder>.unfinished`, which this command makes and marks as its own; a
  folder of that name without the mark is not touched. When everything is there, all files and the list are read once more
  from the disk, each file is compared with the SHA-256 of the catalog, and the folder gets its name.
- After a stop, the same command goes on in the unfinished folder. It stops at a file there that it did not write or that was
  changed since, and says which.
- The export is the catalog at one moment (`takenAt`). When somebody changes it meanwhile, the change is fetched too; when
  that goes on, the command stops and says so.
- When the server does not have a file any more, or a damaged one, the export stays unfinished and the command exits 1.
  `--accept-missing` finishes without such files, and the list marks them with `"file": null`.
- The folder has each file as `<name>.<ext>` and the list `_media.json` (`foliwake-media-export/2`): `name`, `kind`,
  `title`, `alt` (one text or one for each language; `""` is decorative, `null` none given), `tags`, `formerNames`,
  `version`, `sha256`, `bytes`, `ext`, `original`, `file` and the old `id`. A download has the `ext` `fwdl` in the list, and
  in `original` the extension of the file, which its copy in the folder has too; `original` is `null` for the others. A part of a name that Windows keeps for itself (`con`) gets a `_` in
  front in the file name.

**Import** reads lists of the first version (`foliwake-media-export/1`) too, where a download is refused by itself, since they
do not say what extension its file had; a CLI older than this one does not read the
second. An item stays of its kind: a download is a download again, also when its extension is a known one. It only adds. It checks the folder and the site, shows a plan and asks; scripts pass `--yes`.

- A name that the site has is left alone, with the same file or another one. So is an item that has the file under
  one of its former names: the plan says which. A name that an item in the trash of the site keeps is refused.
- New items get title, alt texts, tags and former names, at most 50 for one item; the plan tells them. A former name that
  finds another item of the site is left out.
- Versions before the current one, version numbers, times, authors and ids do not come along. A page that names
  `asset:~as_…` must name the picture by its path; the list has the old ids to look them up.
- What an import has made and not finished is written down in the settings folder of the CLI. The same command on the same
  computer, with an unchanged list, goes on with such items as long as nobody changed them. Without that record they count
  as items of the site.
- A change that nobody answered for is taken as not made after 25 hours, and the import makes it anew. If the first one was
  saved after all, its item is left as it is, and the command says that it may be of an earlier run.
- An item that somebody else changes while the import works on it is left as they made it, and named.
- It exits 1 when a file of the list is not in the site under its name.

`asset export --json` answers `{ server, site, folder, finished, takenAt?, pictures, fetched, bytes, missing }`
(`pictures` counts the files of every kind), `asset import --json` `{ site, from, dryRun, items }`: an item has `name`,
`state` (`new`, `unfinished`, `there`, `different`, `refused`), `why?`, `code?` (the server's refusal), `notes`,
`formerNames` (those it gets now), and when there was work `outcome` (`done`, `failed`, `not-tried`), `changes`, `sent`
and `error?`.

## Large files

`foliwake asset` puts large data files into the site's store and small pointer files into your repository:

```sh
foliwake asset add content/data/stops.fwix   # uploads it, writes stops.fwix.ptr, ignores stops.fwix in git
git add content/data/stops.fwix.ptr content/data/.gitignore
foliwake asset status                        # what the server has of each pointer
foliwake asset fetch --beside                # in another clone: the files back next to their pointers
foliwake asset push                          # every data file over 256 KiB, and the missing files of pointers
```

Pages keep linking the file itself (`./data/stops.fwix`). The commands are the engine CLI's own, with the same flags and
the same output on stdout.

| Command | Exit 0 | Exit 1 | The answer of `--json` |
| --- | --- | --- | --- |
| `add` | every file is stored and has its pointer | a file was refused, or changed while it was sent | `{ added: [{ file, pointer, sha256, bytes, sent, ignored }], failed?: [{ file, problem, code?, sent }] }` |
| `push` | every large and pointed file is stored, but for those in `leftOut` | a file is missing or not stored, or a pointer cannot be used | `{ outcomes: [{ blob, state, code?, message?, sent? }], problems, leftOut, written, sent, reread, hashed }` |
| `status` | the report was made, also when files are missing or refused | a pointer cannot be read, or the server does not answer | `{ states: [{ path, sha256, bytes, store, code?, cached, unused }], problems }` |
| `fetch` | every pointer's file is in the cache | a file is not stored, or another file is in its place | `{ fetched: [{ path, downloaded, beside }], problems }` |

All exit 2 when the command line names too little (a file, a site, a server) or a path that does not exist or is
outside this folder, and when this computer is not signed in. `status`
reports and does not judge: a script that needs every file stored reads `store` in its JSON, or runs `push`.

When an error ends an `asset` command before its work is over, the command exits 1 and prints what it had done and the
reason. `--json` then answers the same object as far as it is filled, with
`error: { problem, code?, outcome?, request? }` and, where files were left, `notTried`. A command line that is refused
(exit 2) has `{ error: { problem, code: "USAGE" } }`; a word right after a command that takes none (`asset check foo`)
names no command, and has no JSON.

- The server is `--server`, else the one of the folder's link, `FOLIWAKE_SERVER` or the default server; the site is
  `--site`, else the folder's link. Both are named on stderr. In a project folder that is not linked, the default server
  is not used: name one. The sign-in needs a role that may write files (admin, developer or author; no CI key).
- A file that fails does not stop the others: the command goes on, names each such file on stderr and exits 1. In the
  outcomes of `push` it is `refused` (the server said no to the file), `unverified` (the server has no verdict on it;
  run the command again), `failed` (its upload came to nothing, or the file changed or cannot be read) or `missing`
  (only its pointer is here); `sent` is what was uploaded of it all the same. A pointer that cannot be read is named in
  `problems`. The command stops when nothing else could be stored either: no sign-in, no grant, a site without its
  store, a server that fails or cannot be reached.
- Only files inside the folder that the command runs in are read and written, and the output names each by its real
  path from there. A content folder or a file that is a symbolic link is refused, and so is a link that leads out.
- A pointer is written only after the server accepted the file, and only when the file is still the one that was sent.
  The file is added to the `.gitignore` of its folder unless Git ignores it already. The site needs its first code
  release before it can store files, and its `files` setting must allow the kind.
- A file larger than one part (the server decides, 16 MiB) is read and sent part by part. After an interruption, also
  Ctrl-C, run the command again: it goes on from the part the server has. A server keeps an unfinished upload for 7 days at most, and one
  whose parts wait on its own disk begins again after a restart of the server.
- An indexed file (`.fwix`) is not checked on this computer. The server checks the whole file before it accepts it, so a
  damaged file is refused only after it was sent. A [video](#videos) is checked here too, before it is sent.
- **Indexed files and videos over 64 MiB** are stored first and checked afterwards, which takes minutes for gigabytes.
  `add`, `push` and `foliwake preview` wait for it: as long as the server gives the check (3 minutes and 1 more for each
  100 MiB) and 5 minutes more. After that, or after Ctrl-C, the same command waits again and sends nothing. `asset
  status` shows such a file as `verifying` or `unverified`. A pointer is enough to have the server check a stored file:
  `push` does it in a clone without the file. The server needs an S3-compatible store for such files.
- A server that is busy with other files, and another upload of the same file, are waited for up to 30 minutes. The time
  that sending takes does not count.
- Progress is one line on stderr in a terminal. In a log, and with `--json`, it is a plain line for each tenth of a
  file, and none for a fast transfer.
- `asset fetch` keeps the files in the user's cache (`~/Library/Caches/foliwake`, `$XDG_CACHE_HOME/foliwake` or
  `%LOCALAPPDATA%\foliwake\cache`; `FOLIWAKE_CACHE_DIR` names another), each checked against its pointer. It never
  writes over an existing file. A download that broke off starts again.
- `asset push` leaves large `.mp4` files alone, with a line that names them, when the site does not take videos. One
  with a pointer is refused then.
- `asset push` remembers the hashes of files that did not change; `--verify`, `FOLIWAKE_HASH_CACHE=off` or `CI` read
  every file.
- `asset status` calls a pointer unused when no page of the folder has a link to its file. Links inside code examples
  count as links. When a page cannot be read, no pointer is called unused.

Two things of an instance are in its files and need no flag:

- `FOLIWAKE_REDIRECT_ORIGINS`, for sites with redirects. The server checks its own addresses by itself, also behind
  the Varnish of `--cache varnish`, so most instances leave it out. Set it when a Cloudflare Worker or a reserve
  origin also delivers a site: add a line of your own to the instance's `.env`, outside the block that
  `foliwake docker` manages, in single quotes, and run `foliwake docker update`:

  ```
  FOLIWAKE_REDIRECT_ORIGINS='{"paper":{"live":["https://www.example.com"]}}'
  ```

- The configuration of the Varnish. The server writes it at every start and when its sites change, and the Varnish
  container loads a changed file within seconds. An update of the server so brings the rules of its version, such as
  the one that keeps sitemaps out of the cache, without a restart of Varnish.

## The sitemap in the answers

A site whose code has `sitemap: true` in `site.yaml` gets a sitemap from the server. What the server reports of it is
shown, and nothing is shown when it reports nothing: the code asks for none, or the server is from before the sitemap
of `site.yaml`.

- After a change of live (`publish`, `project unpublish`, `page unpublish`, `code release`, `code rollback`,
  `release rollback`, `migration commit`, the first release of `code prepare`): `Sitemap /sitemap.xml: 12 addresses.`,
  or `No sitemap:` and the reason of the server.
- After a preview (`preview`, `migration prepare`), also what would change if exactly it went live:
  `Against live: 1 would come, 2 would go.`
- `operation recover` has the same line under each change that it settled.
- `site status` has a row `Sitemap` for live, with the reason when there is none (no live address, closed by the site
  code, no page to list, the last rollback went on without it, the live address changed since the last release), and
  a row `Note` for each note of the server, such as a site setting that is not used any more.
- `code prepare` prints the warnings of the server with their code, among them `SITEMAP_NOT_SHOWN`: the code asks for
  a sitemap that nobody will see, because the site has no live address or its `access.yaml` closes it.
- `--json` has the fields as the server sends them: `sitemap` in a result, `live.sitemap` and `notes` in the status.

## Pages without their other languages

A site whose code has `languages` in `site.yaml` links each page with the same page in the other languages. A page
whose `lang` is missing or does not fit its folder is left out of these links. The server reports such pages from 1
January 2027 on, and the command line prints them after `preview`, `publish` (also with new code), `code release`,
`code rollback` and `release rollback`:

```
1 page in /de (/de/odd): no `lang`; write `lang: de`.
4 pages in /fr (/fr/a, /fr/b, /fr/c): its `lang` does not fit `lang: fr`.
And 7 more pages elsewhere, not listed.
No page in another language links these pages. Write `lang` in the front matter, or in a path mapping rule of the source.
```

One line stands for one folder, or one ending of the addresses, and one reason, with the paths of its first pages.
Nothing is printed when the server reports no such page, or is older and reports nothing.

The server counts among the pages that an operation changed, and among all pages when the operation brought other
site code. A preview counts all pages. So a rollback can name fewer pages than the publication of the same release
did: the publication came with new code, the rollback changed two pages. As many pages are left out on live after
both. Where the count may be of the changed pages only, a last line says so. `--json` has the report as
the server sends it, in `leftOutLanguages`: in the object of `preview --json`; in `operation.result` of `publish --json`
and, when the pages went live with new code (`operation` is `null` then), beside `siteRelease`; in the result of the
other commands.

## Before you publish

`foliwake release diff` shows how the current preview differs from live. It reads only. First come the warnings, above
all the pages that would lose pictures or files, then both releases with their code, the pages, and how to publish:

```
Warnings
  Pictures of Media at fewer places than on live, or gone (1 page):
    /guides/setup (setup): guides/left-arm
```

- Pages are in groups: changed, moved, new, only on live, and those that become a header or footer, or stop being one,
  while the stored page is the same. Each has its addresses in the preview and on live, and its pictures and files by
  name and version (`replaced, version 2 → 3 at 1 place`).
- A data file that a page had beside it and has from Media now, with the same content, is `moved into Media with the
  same content`, and no warning calls it lost; `--json` has it as `movedToMedia`. Each new place of an item stands for
  one file. How often a page linked the old file is not told, so look at a page that linked it twice. With other content,
  or when Media does not tell, the file is lost and the item is added, as the server says.
- A preview can go live in up to three ways: its pages on live's code, its pages with the new code, or, when a migration
  made it, as it is. A public address can go in one of them and stay in another, so each such warning says when. It is
  about a page that becomes a header or footer, a query index, the sitemap or the site icon. An address that
  is no page would be missing then, or would ask for a token where the site applies access rules.
- Pictures that lie beside the pages in a source have no names in a release. For them the command says only whether the
  stored files differ. What cannot be known is said as `Not known`; it does not mean that nothing differs.
- Pages only on live stay there after `foliwake publish`. When a migration made the preview, `foliwake migration commit`
  of that preview takes them off live, and the command says so.
- At the end stands the `foliwake publish --expect sr_…` that publishes the preview you saw, with `--with-code` when it
  has new code. Under each command stands what it sends: `--with-code` builds every live page again. There is no
  command, and the reason instead, when a release moved meanwhile, when something is known against a publication, when
  there is nothing to publish, or when this folder is not linked to the site. `--expect` names the preview and not
  live: the list holds for live as it was read. No command is a promise that the server accepts the publication.
- A code of a newer server that this version does not know is shown as it is. When it says what a publication does,
  there is no command: update the CLI.
- Redirects are of the whole site. When the server tells that the preview changes some, their number is said. They go
  live with new code or a migration when the server accepts them then: it keeps those of live, for example, when
  left-out rows were not agreed to. `foliwake publish` of pages alone leaves those of live.
- `--page <address or id>` shows one page alone. An address on live that another page has in the preview shows both.
  The command to publish then names that page too (`foliwake publish --page setup --expect sr_…`) and sends no other
  one. With `--with-code` every live page is still built again on the new code, and the publication is refused when a
  live page that is not named has edits. There is no command when a publication sends nothing of the page.
  Warnings about the whole preview stay, under a heading of their own.
- The text cuts long lists and says how many entries are left; `--json` and `--page` cut nothing.

Exit codes: 0, everything was compared; 1, it was not, or only in part (`detail.complete` is `false`). With
`--exit-code`, 2 when everything was compared and there are warnings. With `--page` that is about
that page and the warnings about the whole preview.

`--json` answers the server's own comparison (`preview`, `live`, `pages`, `onlyLive`, and `detail` with every page and
warning), and besides it:

- `site`, and `addresses`: where the preview and live are open, each `null` when it is not known;
- `page`: with `--page`, `{ "asked", "ids" }`; `ids` is empty when the page does not differ. `detail.pages` and
  `detail.warnings` are then about that page (or, with `page: null`, the whole preview), `publish` sends that page
  alone, and all else is still whole;
- `publish`: `{ "commands": [{ "command", "code" }], "reason" }`. `code` is the new code that goes live with the pages,
  or `null`. Without a command, `reason` is `NOTHING_LIVE`, `UNKNOWN_CODE`, `PREVIEW_MOVED`, `LIVE_MOVED`, `BLOCKED`,
  `NOTHING_TO_PUBLISH` or `FOLDER_NOT_LINKED`.

When nothing was compared, `error.code` says why: `NO_PREVIEW`, `PAGE_UNKNOWN`, `RELEASES_MOVED` (the preview or live
changed each of the three times they were read), `ANSWER_INCOMPLETE` (the list of pages that the server sent is not
whole), `DETAIL_UNSUPPORTED` (the server is older than this command), or the server's own code.

## Redirects

Put the rules in a table in a content source. For example, add this setting to `site.yaml` and release the site code.

```yaml
version: 1
redirects:
  from:
    - path: moves.csv
```

For the default source, put the table in `content/moves.csv`. A blank status means 301. Use 410 without a destination
to retire an address. A destination must lead to a page of this site.

```csv
Source,Destination,Status
/news/bridge.html,/news/new-bridge,301
/summer-sale,,410
```

When you first add `redirects` to `site.yaml`, the release of that code can go live without the table, because the
server reads it only once live code names it. `foliwake preview` warns of this. After the release, run plain
`foliwake preview` again, check the result with `foliwake redirects check`, and run `foliwake publish --redirects`.

### Move a folder

Keep exceptions in the same table as the folder rule.

```csv
Source,Destination,Status
/old,/new,301
/old/*,/new/*,301
/old/*.html,/new/*,301
/old/map.html,/contact,302
/retired/*,,410
```

The star needs one or more path segments. Give the folder itself its own row. For example, `/old/Maps/City.html`
goes to `/new/maps/city` if that page is available. Only captured ASCII capitals become lower case. A page still at
the old address wins, followed by an exact row. Even an exact row left out for a missing target blocks the folder
rule. The longest matching folder wins. Within it, a fixed ending such as `/*/index.html` takes priority over
`/*.html`, then `/*`. The first matching rule must reach a page directly or give a 410.

Check and list show how many public pages the server verified, up to two example pairs, pages that stay,
exact rows that win and rows left out. A fixed target or a 410 uses a representative address. “At least”
means the server stopped after checking a sample. Even a lower bound of zero can leave working addresses.
Check notes identify the table and row. A comparison shows coverage before and after the change, including
when only the pages change. Publication reviews use the pages that would remain after the operation.

By default, check and list sample the first page of results. Reviews and rollback read all changes. Text
shows up to two folder rules within the first 15 displayed rows. Use `--all` for every row and `--json`
for all the server's examples and exception lists in `coverage`. Older servers can omit this field.
A release test shows the actual answer and identifies the matching rule in `match.pattern`. For a file,
text counts the tested addresses matched by each of up to two rules. Use `--json` for every answer.

### Import a large table

A site can have 100,000 nonempty rows across all languages and up to 32 tables, including up to 1,000 folder
rules. The compiled table must fit in 24 MiB. Before using a folder rule or exceeding 20,000 active rows
or 4 MiB compiled, upgrade the server, all origins and any delivery Workers and brokers together.

- A folder push carries at most 500,000 bytes of inline files together. Each push replaces the previous snapshot.
  Splitting a CSV across files in that push does not increase the allowance. For 100,000 rows, use a synced
  source and run `foliwake preview --redirects` after sync.
- In a synced folder, one CSV and its stored columns must each fit in 20 MiB. For larger inputs, split the rows
  across files, repeat the headings and list each file under `redirects.from`.
- A spreadsheet tab allows 100,000 cells in the columns read, including headings and unused grid rows. For
  three columns, use four tabs of 25,000 data rows, delete spare rows and list each tab separately with its
  `source`, `path` and `tab`.

### Check the site before switching traffic

```sh
foliwake redirects check
foliwake redirects list --channel live --find bridge
foliwake redirects list --changes
foliwake redirects test /news/bridge.html
foliwake redirects test --file crawl.csv --column URL --missing missing.csv
foliwake redirects test --file old.txt --channel live --exit-code --json
foliwake redirects test /news/bridge.html --url https://www.example.org
```

- The default channel is preview. `check` reads the server's selected sources against the pages and code of the
  release and names any checks it had to skip. `list` reads the saved rules. `--changes` compares live with preview.
  Use `--find` for a case-sensitive search of both addresses. Text shows up to 15 rows. `--all` shows every row.
  `--json` includes the complete list of problems or rules, with a final `cursor` of `null`.
- Give `test` a path, a full HTTP or HTTPS URL, a text file with one address per line, or a CSV file. For CSV,
  separate columns with commas or semicolons. Use one column headed `URL`, `Address`, `Path` or `Source`,
  or name its heading with `--column`. A single column of
  paths needs no heading. The CLI removes hosts, queries and fragments locally. It sends paths to the chosen
  Foliwake server by POST, up to 1,000 paths and 1,000,000 bytes per request. If the release changes between
  batches, the run fails. Run it again for one consistent answer. A file of 100,000 addresses can be tested
  in one command. Redirect JSON output to a file for large lists.
- The CLI skips invalid addresses in files and reports their line numbers and text on stderr, including with
  `--json`. It shows up to 15 examples and counts the rest. If no usable address remains, the command exits 1.
- Text groups missing paths by folder. `--missing` writes distinct 404 paths to a new CSV with blank Destination
  and Status cells. Fill those in before using the file. JSON for one address is the individual answer. For a
  file, `release` and `answers` cover the usable addresses in order, including repeats. If the output file
  already exists, the command stops before testing any addresses.
- Release tests cannot see rules outside the release. `--url` asks the named origin directly with anonymous HEAD
  requests, one at a time, at least 200 ms apart, without following redirects. The limits are 100 addresses,
  five seconds per request and one minute overall. The CLI stops on 429 or a server error. An incomplete run
  exits 1 and writes no missing file. JSON gives the observed path, status and Location for each response.
- Exit 1 means a refusal, failed check or incomplete test. With `--exit-code`, a successful check with omitted
  rows, a nonempty `list --changes` or a test with 404 answers exits 2. Otherwise a completed read exits 0.

### Preview, publish and undo

```sh
foliwake preview
foliwake preview --redirects
foliwake preview --redirects --page news
foliwake publish --redirects --all
foliwake publish content/news.md --redirects
foliwake page unpublish old-news --latest-live --redirects
foliwake release rollback --json
```

Use plain `preview` to send local edits. `preview --redirects` refreshes only the table from the server's selected
sources. Add files, folders or `--page` IDs to refresh those pages from the same sources. Paths supply page IDs
only. The command names the source snapshots the server recorded for that preview when available. Its JSON includes
the operation and the recorded `inputs` when known.

Plain `preview` warns when the server refuses the table or leaves rows out. A successful page preview still
exits 0. With `preview --redirects`, a refused table exits 1. Both commands remember the preview if the server
built one. Run `foliwake redirects check`, fix the source and preview again before publishing.

`publish --redirects` alone publishes just the table. Name the pages to publish with it by path or `--page`.
If those pages are already live, the command still shows the redirect changes and asks to publish them.
If any `--page` ID or address is missing from both the preview and live, the command lists the missing
names and publishes nothing, even with `--yes`.
Use `page unpublish --redirects` with page IDs and `--expect` or `--latest-live` to take pages off live.
These commands use the live code. Release new code separately before reviewing the table again.

To redirect a page's own address as you take it off live, check the row in the unpublish review with `--all`.
If the review includes the replacement, it can go live in the same release. Older servers can still leave it out
because the page occupies the address. In that case, unpublish the page first, delete its source file, then run
`foliwake preview` and `foliwake publish --redirects`. The address can return 404 between the two releases.

The review shows additions, replacements, removals and rows left out, including any live rules lost if only the
pages change. Use `--all` to read every row. Restricted changes can have their addresses withheld. Confirmation
covers that review, both releases and the chosen pages. In a terminal, the question names how many rows will be
left out. Scripts and `--json` need `--yes` and, for omissions, `--accept-omissions` too. Missing consent exits 2
before the write. For example, `foliwake publish --redirects --json` lets a script read the review without writing.

With `--redirects`, the JSON review is in `review`. After a write, check `operation.result.accepted.pages` and
`operation.result.accepted.redirects` separately. For a table alone, `pages` is false. If only part was accepted,
the command warns and exits 1. `publish` reports `outcome` as `partial`. Check live before retrying.
If live already has the requested changes, the server returns `noop`. Both commands report `outcome` as
`nothing` and exit 0. No release was created.

`release rollback` compares redirects too. If the table was the only change, rolling back restores it alone.
A rollback always restores the whole earlier release. A comparison can say the table changed even if it cannot
list the individual rules. Use `--all` for every available change or `release rollback --json` for the one-step plan.
When the table changes, JSON keeps the comparison in `redirects` on the plan, on the operation after
`--yes`, and on the consent error for a named release without `--yes`.
On older servers without comparisons, name the release ID to roll back. The command still asks for confirmation
and checks the expected live release. Redirect commands require a server that supports them.

## publish --json

`foliwake publish --json` (and `project publish --json`) answers one object, also when nothing was published, and
`project unpublish --json` answers the same one:

- `outcome`: `published` (or `unpublished`); `nothing` (there was nothing to do); `refused` (exit 1 or 2, live did not
  change); or `unknown` (exit 1, the server did not say whether live changed: look at `foliwake site status` before you
  run the command again);
- `pages`: the IDs of the pages that went live (or off live), `[]` when none did. New code can go live with no page in
  the list;
- `siteRelease`: the live release this made, else `null`;
- `code`: the code release that went live with the pages, else `null`;
- `operation`: the operation that published the pages on the live code or took them off live. When the outcome is
  unknown, it is as the server accepted it, or `null` when that answer was lost too. It is `null` when they went live
  with new code;
- For `publish`, `error.code` identifies a server refusal when the request failed before an operation was returned.
- `messages`: what people get on stderr: the reason of a refusal and what to do, or a warning of a publication that
  succeeded, for example that the preview could not be built again after it.
- `leftOutLanguages`: only when the pages went live with new code and the server reports
  [pages without their other languages](#pages-without-their-other-languages); else the report is in
  `operation.result`.
- `sitemap`: only when the pages went live with new code and the server says something of the sitemap: its `target`
  and how many `urls` it lists, or why there is `none`; else it is in `operation.result`.

With pages named by file or with `--page`, only those pages are chosen. If none needs publishing, `--redirects`
still offers the table. Without that flag, the command leaves live and its code alone in this case (`nothing`, exit 0).
`publish --redirects` that names no page and finds no row to add, replace, remove or leave out is `nothing` and
exit 0 too, with or without a terminal and `--yes`: there is nothing to agree to.
When nobody agreed to a publication (no `--yes`, or no `--with-code` where there is new code) the outcome is
`refused` with exit 2.

**With new code, what goes live is not the reviewed preview itself.** The server builds the pages again on that code,
from the same source snapshots and with the versions of Media that are current then.

- The command compares the chosen pages with the reviewed preview, and stops before anything goes live when an item of
  Media has another version or number of places, a data file other bytes, or a page other stored picture files. Each of
  these is compared as far as the server tells it.
- The server does not tell all of it of pages that are not on live yet, of pages whose records are damaged, to a role
  that may not read Media, or when it is older. The command names those pages before it asks.
- Texts that Media gives a picture, such as alt texts, are never compared. The command says so before it asks.
- The redirects of the site go live too when the server accepts them then; the question says how many change. When only
  the preview prepared for the release shows them, a terminal asks a second time before anything goes live. With `--yes`
  the command goes on and says it. When the server does not take the redirects as they are, what it says is printed.

New code and pages go live in one release (`migration.prepare`, then `migration.commit`), and one `release rollback`
takes back both. The command checks that live is still the release it started from, right before it commits. The
server does not repeat that check: when another author publishes pages in that last moment and this release holds the
same versions of them, it still goes live, and one rollback then goes back to the other author's publication. Any
other change of live in that moment makes the server refuse the release.

## Data files and pointers in preview

`foliwake preview` in a linked folder sends every file of `content/` that the server's push takes: pages (`.md`),
images, data files (`.geojson`, `.mp3`, `.mp4`, `.csv`, `.json`, `.txt`, `.fwix`), the tables of collections (also
`.jsonl`), companion records (`<file>.companions.json`), narration sidecars (`<file>.mp3.source.json`), prepared
companion files (`.shp.zip`) and pointer files (`<file>.ptr`). Whether the site takes a kind is the server's decision
(its `files` setting); a large or pointed file of a kind the site does not take is refused with its code. `content/`
must be a real folder, not a symbolic link. A file of these types whose path the push cannot carry (a folder or file
name with a space, more than 16 names, more than 400 characters, also once `.ptr` is added) stops the preview with its
path; it is never left out. Files of other types and symbolic links are not sent, and the preview names every one of
them. Names that start with a dot are never sent and not listed. An `.mp4` file is also left out, and named, when the
site does not take videos, whatever its size and its name. The preview asks the files API for that, which needs a
sign-in that may write files. Where the sign-in may not ask, they are left out too, and the line says why; when the
server cannot answer now, the preview stops. A pointer to a video is always sent to be checked, and refused on such a
site. When a file was left out for its type and the server has kinds of data files that this version does not know, the
preview names those kinds; it cannot tell whether the file is one of them.

A page that links a data file of a kind the site does not take gets the warning `CONTENT_DATA_NOT_ALLOWED` from the
server, or an error in a field of a block. With the warning alone the preview is built, the page can be published, and
its link leads nowhere: check `files.allow` of the site (`foliwake site show`). An older engine does not warn.

Plain `preview --json` answers one object, also when it is refused (exit 1):

- `siteRelease`, `previewUrl`: the preview, or `null`;
- `notSent`: every path of `content/` that was left out, `{ "path", "reason" }` with the reason `type` or `symlink`;
- `unknownKinds`: the kinds of data files that only the server knows (see above);
- `redirects` holds the server's table report when available, including `accepted`, `errors` and `omitted`.
- `leftOutLanguages`: the server's report of [pages without their other
  languages](#pages-without-their-other-languages), when it has one.
- `sitemap`: what the server says of the sitemap with this preview live, as the text prints it: `target`, `urls`,
  `none` with the reason when there is no sitemap, and `changes` against live. Absent when the server says nothing.
- `problems`: what the server found in the pages (`code`, `severity`, `file`, `line`, `message`, `hint` and so on), or
  one problem that says why the preview stopped. With exit 0 there are warnings only, for example that the address of
  the new preview could not be read. Such a warning can also stand after the error of a refused preview.

`publish --json` answers the problems of refused pages in `operation.result.diagnostics`. Both commands print the same
problems on stderr, also with `--json`.

- A pointer file stands for a file already in the site's store. It must be exactly what `foliwake asset add` writes
  (see [Large files](#large-files)); any other spelling is refused here with `CONTENT_POINTER_INVALID`, before
  anything is sent.
- When a real file sits beside its pointer, the real file is not in the push (`sources.push`) payload: it is used
  only to upload the bytes the pointer names when the store lacks them, and only when its size and SHA-256 are the
  pointer's (`CONTENT_POINTER_MISMATCH` otherwise). Committed files of `content/` still travel in the Git bundle
  of the code, as before.
- A data file larger than 256 KiB is uploaded on its own through the server's files API (one request, or parts,
  as the server decides); the push carries a pointer in its place. When the files sent as they are would make the
  push larger than 500 KB, or its request (paths and base64 data) larger than the server's 1 MB, smaller data files
  go by pointer too, largest first. Pages, images, companion records, sidecars and prepared companion files never
  go by pointer: when they alone are too large, the preview stops before anything is uploaded.
- If somebody builds a preview while your pages are being sent, the server refuses to replace it. The command stops
  and leaves your last local preview record alone. Run `foliwake preview` again.
- The server reads tables as the live code names them. A table that only your new code names may not be read
  yet, so the release of that code can go live without it. The preview then warns with `PREVIEW_TABLES_UNREAD` and names the
  tables. After you publish the code, run `foliwake preview` once more, then `foliwake publish --redirects` for a
  redirect table or `foliwake publish` for the table of a collection. The command compares with the commit of the
  live code. When it does not know that commit, it warns only of redirect tables, and only when the preview has no
  redirects. It does not warn of tables in other sources, such as a connected Sheet.
- A redirect CSV named in `redirects.from` in the commit's `site.yaml` for the pushed source travels inline, even
  above 256 KiB. A pointer for it stops the push. If it cannot fit with the other inline files in 500,000 bytes,
  [use a synced folder or Google Sheets](#import-a-large-table). Set `redirects.from` to the new inputs,
  release the setting, sync the source and run `foliwake preview --redirects`.
- The tables of collections never go by pointer either, whatever their size: the engine reads a table whole and never
  serves it. They are the `.csv`, `.json` and `.jsonl` files that `collections/<name>.json` of the commit that is
  sent names in its `from` for the site's source of `content/` (`from.source` is that source's id, `content` when it
  is left out). Uncommitted collection files and hidden ones (`collections/.draft.json`) do not count. A pointer file
  in place of a table stops the preview, as the engine refuses it.
- Before the push, one batch check asks the server which of these files it holds (one entry per distinct file,
  however many paths name it); the missing ones with a local copy are uploaded, and a pointer whose file is neither
  stored nor here stops the preview. Files uploaded before a later file was refused stay stored on the server; the
  push does not happen.
- Storing files needs a sign-in whose role on the site may write files (admin, developer or author); a CI key
  may not. The files API is never followed through a redirect. The server limits file requests per account
  (120 a minute): a rate-limited request waits as long as the server asks (or backs off) and is sent again, up to
  8 tries; after that the preview stops and says to wait a minute.
- Two paths that differ in case only (`Map.csv`, `map.csv`, also their pointers) are refused before any upload,
  as the server would refuse them. A file that grows between planning and reading stops the preview; a file that
  shrinks or changes at the same size in that moment is not detected (its new bytes are sent).

A folder of pages and images only makes no files API request. A server whose engine does not take data files
from a project folder (older than file layer slice 4d, foliwake/foliwake#119) is recognised in two ways: its first
batch check finds no files API, and then nothing is pushed or uploaded; or, for a folder without large or pointed
files, it receives the push and refuses its data paths, and the preview does not change. Either way the CLI names
the engine it needs.

## Remove a source for good

A content source that is paused and whose pages are off live can be taken out of its site:

```sh
foliwake source remove old-docs --dry-run   # the plan; nothing is changed
foliwake source remove old-docs             # the plan, a question, then every step
```

The plan is the server's: what goes (its entry in the settings, its pages in the preview, its files on the server with
their size and when they go), what stays, warnings, and each reason that blocks the removal with the way out. The
removal cannot be undone, so you type the id of the source. Without a terminal, and with `--json`, `--confirm <id>`
says the same. Then the command

1. takes the source out of the site,
2. makes a preview of every page and waits for it,
3. lets the server compare that preview with the pages of live and of the other sources.

A preview that differs stops it and the difference is told. The files go with the ordinary cleanup of the server, about
a week after the removal. The command never publishes.

**Interrupted?** Run the same command again. It asks the server for the plan, waits for a preview that is still being
made, and does only what is left. When the answer to a step is lost, it asks for the plan as well and sends nothing
twice; when it cannot tell whether only its own step changed the plan, it asks you again.

**When something else changed the plan**, before a step or between two of them (another preview, other settings), the new
plan is shown and you are asked again.

**Lost removals.** After an older state folder was restored, the server may have to write back removals that it lost
before anything else. The command says so and asks for that alone (you type `write back`): it removes no other source. Then
it shows the plan of your source and asks again. `--confirm` counts for one question, so without a terminal the command stops after such a repair,
or when the plan changed; run it again to go on.

`--json` prints one object: `site`, `source`, `outcome`, `steps` (what this run did: `repair`, `remove`, `preview`,
`compare`), `preview` (the operation of the preview it made and the problems of its pages, or `null`) and `plan`, as the
server told it last. After a failure `error` is there too, and `outcome` is `null`; a failure before the first plan is
`error` alone.

| Exit | `outcome`                                                                                            |
| ---- | ---------------------------------------------------------------------------------------------------- |
| 0    | `planned` (`--dry-run`), `waiting` (only the cleanup of the files is left), `done`                   |
| 1    | `blocked`, `declined`, `repaired`, `changed`, `differs` (the preview), `incomplete`, or an `error`   |
| 2    | a wrong command line, or no `--confirm` where nobody can be asked: nothing was changed               |

It needs a server whose engine has `sources.removePlan` and `sources.remove`; an older one is answered with
`PROCEDURE_UNKNOWN`.

## Compatibility

The CLI speaks core over HTTP as `@foliwake/core-contract` describes it, and names itself to the server in
`X-Foliwake-Cli`. A server older than the CLI answers `PROCEDURE_UNKNOWN` for an operation it does not have; the
CLI then says to update the server or use an older `@foliwake/cli`. `GET /api/version` on the server names its
engine and contract.

Of these, the core API version (`api`, now 1) is the one the CLI compares: the engine's version is its own (it is
not a version of this package), and the contract digest changes with every addition, which API 1 allows. The CLI
says when the API versions differ (see [Updates](#updates)). The same API version does not mean that the server has
every operation of the CLI: one it lacks is still answered with `PROCEDURE_UNKNOWN`, as above.

## Updates

At the end of a command the CLI may write lines on stderr: one when npm has a newer `@foliwake/cli` (a prerelease
only to someone on a prerelease), and one for each server that speaks another core API version than the CLI (a newer
one asks to update the CLI, an older one to update the server). The servers are those the command sent a core
operation (`whoami` after a sign-in included) or a `foliwake asset` request to; the requests of `login` and `logout`
themselves (device sign-in, revoking a token) do not count. At most 8 lines are written.

These lines come from answers kept on this computer, so a newly found version shows in a later command, not in the
one that asked. A check is launched at most once per UTC day for npm and once per UTC day for each server: the first
command of the day that needs it creates that day's attempt file, which only one of the commands running at the
same time can do, and a short background process with a 1.5 s timeout writes the answer into it. The command never
waits for it. A clock set back does not check again for a day already checked; a day more than one day ahead of
the clock (a clock that was wrong) is ignored, and removed at the next check. A failed check keeps the earlier
answer, and an answer is shown for at most a week after it came. The answers, and the origins of the servers they
are about, are kept in `update-check/` in the settings folder (`$FOLIWAKE_CONFIG_DIR`, else
`$XDG_CONFIG_HOME/foliwake`, else `~/.config/foliwake`). When that folder cannot be written, no check is made.

The checks make two kinds of requests, without a sign-in:

| To | Request | Sent with it |
| --- | --- | --- |
| the npm registry | `GET https://registry.npmjs.org/-/package/@foliwake%2Fcli/dist-tags` | an `Accept` header |
| a server as described above | `GET <server>/api/version` | an `Accept` header |

No token, cookie, user agent, CLI version or site is sent, and the registry is not told which servers you use. Like
any request, each one shows the receiving service your network address.

Nothing is shown, and no check is made, with `--json` or `FOLIWAKE_CONTENT_TYPE=json`, when stdout or stderr is not
a terminal, in CI (when `CI` is set, to any value, or one of `CONTINUOUS_INTEGRATION`, `GITHUB_ACTIONS`, `GITLAB_CI`,
`BUILDKITE`, `CIRCLECI`, `TRAVIS`, `TF_BUILD`, `JENKINS_URL`, `TEAMCITY_VERSION`, `CODEBUILD_BUILD_ID`,
`BITBUCKET_BUILD_NUMBER`), with `FOLIWAKE_NO_UPDATE_CHECK=1`, or with `NO_UPDATE_NOTIFIER` set. These turn off the
automatic checks only: `foliwake update` (also `--check`, `--json` and in CI) asks the npm registry, except in the
engine's own `foliwake`, which refuses `update` first.

`foliwake update` installs the update itself only for a global install of npm on macOS or Linux: one in npm's
global folder of the running Node.js, or of `npm_config_prefix`. It runs npm as an absolute executable (beside the
running Node.js first, then the first executable `npm` in an absolute folder of `PATH`), in the folder of that
install above its `node_modules` (`<prefix>/lib`), not in the folder you started it in, and only when
`npm root --global` there names the global folder this CLI is in. The command is shown first and asked in a terminal
(`--yes` without one, or with `--json`). It never uses sudo: when the global folder is not yours to write, it prints
the command instead. Afterwards the version in that folder is read again. Only the latest version there counts as
updated (`updated: true`). When npm succeeds but another version, or none, is read, the command ends with exit code
1; when npm fails, with npm's exit code (127 when it could not be started). Another copy of `foliwake` earlier in
your `PATH` is not changed.

Every other install gets the command to run, and `foliwake update` changes nothing: a global install of pnpm (pnpm
11's layout included), Yarn 1 or Bun gets that manager's exact command, and so does a global install of npm on any
other system than macOS and Linux (Windows included). A copy in pnpm's shared store counts as pnpm's global install
when a link of pnpm's global folder resolves to it; otherwise its install is not known, and it gets pnpm's global
command with a note that a project's dependency is updated in its project, and no `command` in the JSON answer.
A dependency of a project gets the command of its nearest lockfile's manager, keeping it in `dependencies` or
`devDependencies` where its package.json lists it; one its package.json does not list gets an explanation and no
command. `npx` needs no update (`npx @foliwake/cli@latest` runs the latest). An install it does not recognise gets
npm's global command as an example. `--check` only reports. `--json` answers
`{ current, latest, method, command, updated, installed }` (`command` is null where there is none to name). A server
in Docker is updated with `foliwake docker update`.

## Limits

- No command renders or stores content locally: `blocks render`, `serve`, `server`, `api serve`, `admin`,
  `config trust`, `account bootstrap|invite|link` need the engine (a server in Docker runs them:
  `foliwake docker exec -- <command>`). `dev` without `--remote`, and `page check` of a project that is not linked to a
  site, run the engine in Docker.
- `--config`, `--content`, `preview|publish --site`, and `operation recover --break-lock` (they act on a local
  configuration or state) answer that they need the engine.
- `--timings` prints only the total time; the phase timings are measured by the engine.
- `create` writes the project with `create-foliwake`; its texts are create-foliwake's, not the engine's own
  `create`. The server choice and sign-in questions are the same.
- Commands default waits to a 30 s settle delay, as the engine CLI does against a server (the server's own delay
  is not read).
- `dev` without `--remote` needs Docker and an image whose engine has `FOLIWAKE_DEV_LISTEN_HOST` (older images
  listen inside the container only, and the page does not open).
- `dev --remote` has no block catalog: `/_dev/blocks` and `/_foliwake/blocks` answer 501 until the open block
  renderer exists (the engine's `foliwake dev` has it).
- `dev --remote` signs in to a protected site with HTTP Basic only, not with your `foliwake login`.
- `dev --remote` shows no content errors: the content is the deployed site's, checked when it was published.
- `site create` / `connect --create` always name the organisation: the only one where you may create sites, or the
  one chosen (`--org`, or asked in a terminal); a server still answers a call without `org` with its own default.
  The repository defaults to the folder's Git `origin` as an https:// address; there is no check that the server
  can fetch it until the first `code deploy --rev`.
- `site create` / `connect --create` check the names of the settings they take, not their values (except that
  `collections` is `{}`), nor the file kinds in `files.limits`, which depend on the server: what the server refuses
  there is known only after the site exists.
- `site delete` keeps the site's bucket: the operator empties it before a site with the same id can be created.
  Organisations cannot be renamed or deleted, and only the installation's owner creates them.
- `org list` / `org create` / `site delete` need a server with core `org.create` and `sites.delete`
  (`PROCEDURE_UNKNOWN` on an older one).
- `source add` does not narrow another source for you: when the project's `content` source owns the whole site
  (`/`), it prints the `site set … owns` to run first. `--allow-private-host` is accepted only from the
  installation's owner, and only by a server that takes a new source's `operator` settings (older ones refuse
  it at the field).
- `release diff` does not compare the texts of a page, also not with `--page`: it says that something else differs, and
  the dashboard shows the two texts. It names neither the changed files of the code nor what they change on pages, and
  it compares the current preview with live only, not a branch and not any two releases.
- `preview` hashes every large and pointed file of `content/` on each run: the engine's hash cache (file-layer
  §8.4) is not ported, which costs time on large folders, not correctness.
- One push carries at most 500 KB of files sent as they are (pages, images, records and the data files that still
  fit), and at most 1 MB as a request with their paths; pages, images and records over either are refused.

## Command reference

<!-- commands -->

Every command also takes `--help`; those that call a server take `--server <origin or host>`, `--json`
and `--debug`.

### `foliwake account keys create`

Make a CI key: it may only deploy code and update branch previews of the named sites (role ci); shown once, kept as a
hash (core account.keys.create)

- `--label <value>`: what the key is for, e.g. the pipeline (shown in `account keys list`)
- `--org <value>`: the organisation of the sites (default: the only one you administer)
- `--site <value>`: a site the key may release code of (repeat for several)

### `foliwake account keys list`

Your signed-in computers and the CI keys of the organisations you administer; never a key itself (core account.keys.list
and account.keys.ci)

### `foliwake account keys revoke [key]`

Revoke a key at once: a CI key of an organisation you administer (ci_…), or one of your signed-in computers (key_…). It
cannot be undone, so it asks first (core account.keys.revoke)

- `--yes`: do not ask; required without a terminal and with --json

### `foliwake asset add`

Put pictures, and any file you name, into the media catalog; upload data files and write a pointer beside each

- `--all-pages`: with --update: also when several pages show the picture; all of them get the new one
- `--allow-duplicate`: a second item over a file that is in the catalog already
- `--alt <value>`: what the picture shows, for people who do not see it
- `--as <value>`: the name of the file in the catalog, for example signs/left-arm
- `--as-file`: with --as: keep the file as it is, unchecked and only to be downloaded, whatever its type
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)
- `--tag <value>`: a tag (may be given several times)
- `--title <value>`: its title (default: the last part of its name)
- `--update`: where the name shows another file: add this one as its new version

### `foliwake asset check`

Whether every asset: name in the working files here leads to something in the media catalog

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset drafts`

The draft pictures of this project beside the media catalog, and how to send them

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset export [folder]`

Copy the files of the media catalog into a new folder, with a list of their names and texts

- `--accept-missing`: finish without the files the server does not have any more; the list marks them
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset fetch [folder]`

Download the files a folder's pointers stand for into the local cache, or the file of a media catalog item

- `--beside`: also write each file beside its pointer (never over an existing file)
- `--file <value>`: only the pointer of this file (the path without .ptr)
- `--item <value>`: instead: the current file of this item of the media catalog, into the cache and into the folder you
  are in
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)
- `--to <value>`: with --item: the new file, inside this folder (default: the last part of its name, with its extension)

### `foliwake asset import [folder]`

Add the files of an export to the media catalog of a site, under the same names

- `--dry-run`: only show the plan
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)
- `--yes`: do not ask (scripts)

### `foliwake asset ls`

The items of the site's media catalog: pictures, recordings, videos, data files and downloads

- `--folder <value>`: only items below this folder, subfolders included
- `--query <value>`: only items with this text in their name, title, alt text or tags
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)
- `--tag <value>`: only items with this tag (several: with all of them)
- `--trash`: the items in the trash instead, the last one put there first
- `--type <value>`: only items of this kind; file: one that is only downloaded

### `foliwake asset mv [name] [to]`

Rename or move an item of the media catalog; its old name still finds it

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset push [folder]`

Upload the large files and the missing pointed files of a folder; write their pointers

- `--all-pages`: with --update: also pictures that several pages show; all of them get the new one
- `--allow-duplicate`: with --images: a picture that another item shows gets an item of its own
- `--assets-over <value>`: files larger than this many bytes go by pointer
- `--images`: also put the pictures of the folder into the media catalog
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)
- `--update`: with --images: a changed picture becomes the new version of its item
- `--verify`: read and hash every file; trust no cached hash

### `foliwake asset request [id]`

What became of a change of the media catalog whose answer was lost

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset restore [name]`

Take an item out of the trash of the media catalog, with its names and versions

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset review [names]`

Look at the draft pictures in your browser, choose, and get the list that `asset send` takes

- `--open` / --no-open: open the page in your browser
- `--out <value>`: write the list to this new file
- `--port <value>`: the port of the page (default: a free one)
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset send [names]`

Send the draft pictures that you approved together: first a list of them, then exactly that list

- `--all-pages`: with --list: also replace pictures of which not all pages are known
- `--approved <value>`: with --list: do not ask, the list with this SHA-256 is approved (scripts)
- `--dry-run`: with --list: only check it and print its SHA-256
- `--list <value>`: send the pictures of this list
- `--save <value>`: write the list to this new file; nothing is sent
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset show [name]`

One item of the media catalog: its texts, former names and versions

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset status [folder]`

The pointers of a folder: stored, missing or refused; cached locally; unused

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset tag [name]`

Add tags to an item of the media catalog, or remove them

- `--remove <value>`: a tag to remove (may be given several times)
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset trash [name]`

Put an item of the media catalog in the trash; asset restore takes it out again

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake asset unused`

Items of the media catalog that no checked page names (live, the preview, the working files here), largest first

- `--folder <value>`: only items below this folder, subfolders included
- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)
- `--tag <value>`: only items with this tag (several: with all of them)
- `--type <value>`: only items of this kind; file: one that is only downloaded

### `foliwake asset usage [name]`

Which pages use a picture of the media catalog: live, in the preview and in the working files here

- `--site <value>`: the site's id (default: the folder's link, .foliwake/connection.json)

### `foliwake branch bootstrap`

Once: seed the default branch preview from live code; a no-op when it exists (core branches.bootstrap)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake branch delete [branch]`

Stop serving a branch preview (its hosts answer 404); its code and selection history stay (core branches.remove)

- `--expect <sel_…|none>`: the selection of the branch you saw (`branch list --json` shows it; `none`: the branch had no
  preview); refused when it is another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-selection`: expect the branch's selection as it is now (read once, before the request)
- `--sequence <value>`: deployment ordering (a positive integer such as the CI run id), instead of --expect: refused as
  superseded when a request with a higher sequence already updated or deleted this branch
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake branch history [branch]`

Selection history of one branch (core branches.history)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake branch list`

Branches, their code and preview URLs (core branches.list)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake branch update [branch]`

Prepare code from a commit (or use --code) and show it in that branch preview; live is unchanged (core branches.update)

- `--code <value>`: an already prepared code release (cd_…) instead of preparing one
- `--expect <sel_…|none>`: the selection of the branch you saw (`branch list --json` shows it; `none`: the branch had no
  preview); refused when it is another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-selection`: expect the branch's selection as it is now (read once, before the request)
- `--rev <value>`: the commit to prepare the code from, a branch, tag or full SHA (default HEAD)
- `--sequence <value>`: deployment ordering (a positive integer such as the CI run id), instead of --expect: refused as
  superseded when a request with a higher sequence already updated or deleted this branch
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake code deploy`

Deploy a commit of the site's frontend: prepare it, rebuild every page against it in preview and, with codeRelease auto,
release exactly that pair when its checks pass (core code.deploy). Its progress goes to stderr while it runs (one JSON
event per line with --json); `operation list` shows it too

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--rev <value>`: the full commit SHA to deploy
- `--sequence <value>`: deployment ordering, e.g. a CI run id; an older one than live code is not released
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake code prepare`

Copy JS/CSS from a clean commit into an immutable code release; on a site with a live release, live and preview are
unchanged. On a site without one it changes live: it makes release 1, this code and no pages, and waits for its cache
refresh (core code.prepare)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--rev <value>`: the Git revision to copy, a branch, tag or full SHA (default HEAD); the checkout must be clean
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--wait-timeout <value>`: limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s);
  still pending then: exit 3, `operation recover` finishes it

### `foliwake code release [code]`

Make a prepared code release live code; pages stay as they are; refused when live is not the release you expected (core
code.release)

- `--expect <value>`: the live site release you saw (sr_…, as `site status` shows it); refused when live is another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-live`: expect the live release as it is now (read once, before the request)
- `--rev <value>`: the commit the code was prepared from (full SHA), when it was prepared from several
- `--sequence <value>`: deployment ordering, e.g. a CI run id: refused as superseded when live code was released with a
  higher one
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--wait-timeout <value>`: limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s);
  still pending then: exit 3, `operation recover` finishes it

### `foliwake code rollback [to]`

Make earlier live code live again; pages stay as they are. Asks first. Refused when live is not the release you expected
(core code.rollback)

- `--expect <value>`: the live site release you saw (sr_…, as `site status` shows it); refused when live is another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-live`: expect the live release as it is now (read once, before the request)
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--wait-timeout <value>`: limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s);
  still pending then: exit 3, `operation recover` finishes it
- `--yes`: do not ask; required without a terminal and with --json

### `foliwake connect`

Link this project folder to a site on your Foliwake server: a new one or an existing one

- `--create <value>`: create this new site and link the folder to it
- `--force`: replace the link of a folder that is linked already
- `--insecure-storage`: keep the token of a sign-in in a 0600 file even when a system keychain works (without one, the
  file is used anyway)
- `--interactive` / --no-interactive: ask for what the flags leave open (default: only when stdin and stderr are a
  terminal)
- `--link <value>`: link the folder to this existing site
- `--org <value>`: the new site's organisation (default: the only one where you may create sites; several: asked in a
  terminal, refused without one)
- `--repository <value>`: the new site's repository (default: this folder's Git origin as an https:// address; `none`:
  no repository yet)
- `--skip-settings`: create the site even when it cannot take every setting of foliwake.config.json (they are listed);
  default: refused before anything is created

### `foliwake create [folder]`

Create a new site frontend: blocks, styles, local pages, checks and workflows

- `--connect` / --no-connect: --no-connect: never ask «Connect to a Foliwake server?» (default: asked at the end in a
  terminal)
- `--create-site`: at the end, create the site (id: --site, else the folder name) on your server, as `site create`
- `--git` / --no-git: create a Git repository (branch main) and commit the project with your Git identity (default:
  yes); skipped inside an existing repository
- `--insecure-storage`: keep the token of a sign-in in a 0600 file even when a system keychain works (without one, the
  file is used anyway)
- `--install` / --no-install: install Storybook's npm packages; default: asked in a terminal after Storybook, else no
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--keep-existing`: the folder is not empty: add the project next to its files (refused if one would be replaced)
- `--link-site <value>`: at the end, link the project to this existing site on your Foliwake server, as `site link`
- `--org <value>`: with --create-site: the site's organisation (default: the only one where you may create sites)
- `--overwrite`: the folder is not empty: remove its files first (.git is kept)
- `--react` / --no-react: add React support: React and ReactDOM vendored in scripts/vendor/ and the React example block
  poll; default: asked in a terminal, else no
- `--relink`: with --create-site or --link-site in a folder already linked elsewhere: replace that link
- `--site <value>`: the site id on your Foliwake server, if you know it (the README uses it); empty: none. A site this
  command creates needs at most 12 lowercase letters, digits and single inner hyphens, starting with a letter; a folder
  name that does not fit is asked about (a valid id suggested), or refused without a terminal
- `--storybook` / --no-storybook: add Storybook for the blocks: .storybook/ and npm scripts; default: asked in a
  terminal, else no
- `--template <value>`: minimal: one page and one block (default); examples: two pages and three blocks, one with
  JavaScript; or the name of a demo of the Foliwake showroom, such as australia: downloaded from GitHub

### `foliwake credential list`

Credentials the content sources use: set or not, from the environment or stored; never the value (core credentials.list)

- `--site <value>`: only the credentials this site's sources use (default: every site you administer)

### `foliwake credential rm [name]`

Removes a stored credential (the installation's owner); refused while a source uses it. Its value is gone then, so it
asks first (core credentials.remove)

- `--yes`: do not ask; required without a terminal and with --json

### `foliwake credential set [name]`

Stores a credential value on the server (the installation's owner): a source names it in `credentials`; the next sync
uses it without a restart. The value is read from a file or stdin, never from the command line (core credentials.set)

- `--from-file <value>`: read the value from this file (a Google service-account JSON key is checked)
- `--from-stdin`: read the value from standard input

### `foliwake dev`

Serve working files with live diagnostics (http://127.0.0.1:3000)

- `--config <value>`: project configuration (default: $FOLIWAKE_CONFIG, else ./foliwake.config.json in this folder)
- `--content <value>`: this folder instead of the site's content sources; refused when they need the page ledger
- `--image <value>`: without the engine on this computer: the Foliwake image dev runs in (default: the image of the
  Docker instance this folder is linked to, or of the only one; else ghcr.io/foliwake/foliwake:main)
- `--port <value>`: port to listen on (default 3000)
- `--remote <[preview|live]>`: content from the deployed preview (default) or live site, local components/, scripts/ and
  styles/; endpoints from ./foliwake.remote.json. Live only when named; never a fallback
- `--remote-auth-env <NAME>`: with --remote-url: NAME of the environment variable holding the HTTP Basic password (never
  the password itself)
- `--remote-auth-user <value>`: with --remote-auth-env: the HTTP Basic user name
- `--remote-config <value>`: with --remote: another endpoints file than ./foliwake.remote.json (same format,
  secret-free)
- `--remote-url <value>`: remote mode with this site origin instead of foliwake.remote.json (https; http only for
  loopback)
- `--site <value>`: site id from the project configuration (required when it lists several sites)
- `--watch`: watch local components/, scripts/, styles/ and Markdown content and reload open browser pages after changes
  (one reload per burst of saves; problems are shown in the page until fixed). Without it, refresh by hand
- `--watch-polling` / --no-watch-polling: with --watch: detect code changes by polling file stats (default on macOS);
  --no-watch-polling: native file-system events (default elsewhere). Precedence: this flag, then
  FOLIWAKE_WATCH_POLLING=1|0, then CHOKIDAR_USEPOLLING, then the platform default

### `foliwake docker backup [name]`

Back up an instance to one .tar.gz on this computer: its data, its settings and which image ran.

- `--include <value>`: a file of this computer to take along, such as a proxy configuration or a finished dump
  (repeatable)
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--keep-local <value>`: once the copy is good, keep only so many of the archives that --to-remote made in the default
  place on this computer; one whose copy was not verified is never deleted (default: all)
- `--out <value>`: the archive to write (default:
  ~/.config/foliwake/docker/&lt;name&gt;/backups/&lt;name&gt;-&lt;time&gt;.tar.gz)
- `--to-remote`: also send an encrypted copy to the bucket (`docker backup-setup`)

### `foliwake docker backup-setup [name]`

Set up encrypted copies of an instance in a bucket of its own.

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker backup-status [name]`

The age of the last good encrypted copy of an instance, one that was uploaded and read back.

- `--bucket`: ask the bucket
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--max-age <value>`: the hours after which a copy is too old (default: 30)

### `foliwake docker backup-timer [name]`

Print a systemd timer and a cron line that run `docker backup --to-remote` every night; nothing is installed.

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker compare [name]`

Compare what an instance knows of each site with its bucket: the live and the preview release. It only reads.

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker configure [name]`

Change settings of an instance, then recreate it (the data volume stays). Only the given flags change; other lines of
its .env are kept.

- `--bind <value>`: address the port is published on (127.0.0.1 or 0.0.0.0)
- `--cache <value>`: a Varnish in front of the live sites, on a port of its own (none: remove it)
- `--cache-port <value>`: with --cache varnish: its port (default: the first free one from 8090)
- `--cache-slices <value>`: with Varnish: memory of its own for slices of large indexed files, such as 256M, besides
  that of the pages; Varnish starts again with an empty cache (none: remove it, and the offer)
- `--domain <value>`: sites at &lt;site&gt;.live.&lt;domain&gt; and &lt;site&gt;.preview.&lt;domain&gt;
- `--image <value>`: the image (tag or digest)
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--jaeger-port <value>`: with --traces jaeger: the UI port on 127.0.0.1
- `--jaeger-store <value>`: with --traces jaeger: in memory (default) or on disk for a week
- `--offer-slices` / --no-offer-slices: tell readers of large indexed files that slices exist, once Varnish has the
  memory for them
- `--otlp-endpoint <value>`: with --traces external: the OTLP/HTTP endpoint (headers from $OTEL_EXPORTER_OTLP_HEADERS or
  asked hidden)
- `--port <value>`: port on this computer (the public address follows when it was the default
  http://localhost:&lt;port&gt;)
- `--public-origin <value>`: where browsers and `foliwake login` reach the server
- `--trace-url-template <value>`: with traces to your own collector: its trace page with {traceId}
  (FOLIWAKE_TRACE_URL_TEMPLATE; "" removes it). With Jaeger the CLI sets it
- `--traces <value>`: traces: none, Jaeger beside the server, or your own OTLP collector

### `foliwake docker exec`

Run the foliwake CLI inside an instance's server container (it reads the container's settings):
`docker exec [name] -- <args>`

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker install [name]`

Install a Foliwake instance in Docker: pull, start, and the owner's sign-in link

- `--bind <value>`: address the port is published on: 127.0.0.1 (this computer only, default) or 0.0.0.0 (everywhere;
  put HTTPS in front; FOLIWAKE_TRUST_PROXY is then not set)
- `--cache <value>`: a Varnish in front of the live sites, on a port of its own (default: none)
- `--cache-port <value>`: with --cache varnish: its port (default: the first free one from 8090)
- `--domain <value>`: sites at &lt;site&gt;.live.&lt;domain&gt; and &lt;site&gt;.preview.&lt;domain&gt; (default: the
  public origin's host)
- `--image <value>`: the image: a tag, digest or local build (default ghcr.io/foliwake/foliwake:main; never asked)
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--jaeger-port <value>`: with --traces jaeger: the UI port on 127.0.0.1 (default: the first free one from 16686)
- `--jaeger-store <value>`: with --traces jaeger: keep traces in memory (default) or on disk for a week
- `--open` / --no-open: open the owner's sign-in link in the browser (default: asked in a terminal, else no)
- `--otlp-endpoint <value>`: with --traces external: the OTLP/HTTP endpoint (headers from $OTEL_EXPORTER_OTLP_HEADERS or
  asked hidden)
- `--owner-email <value>`: the owner account made at the first start (no mail is sent); not needed when the data volume
  is reused
- `--port <value>`: port on this computer (default: the first free one from 8080; a taken port is refused, never swapped
  silently)
- `--public-origin <value>`: where browsers and `foliwake login` reach the server (default:
  http://localhost:&lt;port&gt;)
- `--pull <value>`: always (default): pull the image, a failed pull stops the install; missing: use the image if it is
  on this engine already (a local build), pull only otherwise
- `--storage <value>`: where sites are kept: the data volume (default) or S3-compatible storage; fixed at the first
  start
- `--storage-bucket <value>`: with --storage s3: the bucket name of each site (default foliwake-{org}-{site})
- `--storage-create-buckets` / --no-storage-create-buckets: with --storage s3: the key may create buckets (default yes)
- `--storage-endpoint <value>`: with --storage s3: the S3 endpoint (https://…)
- `--storage-region <value>`: with --storage s3: the region (default us-east-1; `auto` on R2)
- `--trace-url-template <value>`: with --traces external: your collector's trace page with {traceId}
  (FOLIWAKE_TRACE_URL_TEMPLATE), for links from the dashboard and `operation get`
- `--traces <value>`: traces: none (default), Jaeger beside the server (UI on 127.0.0.1), or your own OTLP collector
- `--yes`: take the defaults without asking whether to change them

### `foliwake docker link [name]`

A new one-time sign-in link (15 minutes) for the owner or another account of an instance

- `--email <value>`: the account's e-mail address (default: the owner of the instance)
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker list`

Foliwake instances on this Docker engine, found by their labels (removed ones whose data was kept: "data only")

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker logs [name]`

The log of an instance's server (or its Jaeger); it holds one-time sign-in links, so keep it private

- `--follow`: keep printing new lines
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--service <value>`: which service (default foliwake)
- `--since <value>`: only lines since a time or duration (e.g. 10m, 2026-11-13T10:00:00)
- `--tail <value>`: only the last N lines

### `foliwake docker remove [name]`

Stop and remove an instance's containers and network, and its settings on this computer. The data volume is kept unless
--delete-data (then the name is typed to confirm, or --yes without a terminal).

- `--delete-data`: also delete its volumes: sites, accounts, storage (cannot be undone)
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--yes`: do not ask; required without a terminal

### `foliwake docker restart [name]`

Restart the containers of an instance

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker restore [name]`

Bring an instance back from a `docker backup` archive, and leave its server stopped.

- `--copy <value>`: with --from-remote: another copy, by its name in the bucket (`<instance>/daily/…`)
- `--from <value>`: the archive `docker backup` wrote
- `--from-remote <value>`: `backup.env`: fetch the last good copy from its bucket, or, when the bucket has no record of
  one, the newest by its name, which is said (never with --replace --yes); its key only has to read
- `--identity <value>`: with --from-remote: the file of the private key
- `--image <value>`: the image that restores (default: the one the backup is of); a newer one can too. With
  --from-remote it also fetches
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--replace`: put the backup in the place of the data that is there (cannot be undone)
- `--yes`: do not ask before --replace; required without a terminal

### `foliwake docker start [name]`

Start a stopped instance, or one that `docker restore` has brought back

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker status [name]`

State, health, image, ports, address, traces and data of an instance; secrets only as "set"

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker stop [name]`

Stop the containers of an instance (data and settings stay)

- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)

### `foliwake docker update [name]`

Pull the instance's image; when it changed, back up the instance (`docker backup`), recreate the server and

- `--backup` / --no-backup: back up the instance before the switch (default; --no-backup skips it)
- `--image <value>`: pin another image (tag, digest, or the id of a local build), kept in the settings
- `--interactive` / --no-interactive: ask for missing values (default: only when stdin and stdout are a terminal)
- `--pull <value>`: always (default): pull, a failed pull stops the update; missing: use the image if it is on this
  engine already (e.g. the id of a local build to roll back to)

### `foliwake inspect page [pages]`

Show what pages use in storage, whether each file is there and what keeps it; reads names, sizes and records only
(admins; core sites.storageGraph)

- `--at <value>`: an earlier live release (sr_…, as `site status` and --json show it)
- `--diff`: compare with the release before
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--max-checks <value>`: check at most this many files (default 300); on the server itself only, refused with --server
- `--preview`: the current preview instead of live
- `--refresh`: read the storage again, past the answer the server keeps for 30 seconds
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--timeout <30s>`: answer after at most this time (default 10s); on the server itself only, refused with --server

### `foliwake login [server]`

Sign this computer in to a Foliwake server through the browser (device code)

- `--browser` / --no-browser: open the approval page in the browser (--no-browser only prints its address)
- `--default`: make this server the default of other commands (the first sign-in always is)
- `--insecure-storage`: keep the token of a sign-in in a 0600 file even when a system keychain works (without one, the
  file is used anyway)

### `foliwake logout [server]`

Revoke this computer’s sign-in to a Foliwake server and forget its token

- `--forget-only`: forget the token here even when the server cannot revoke it (it then stays valid there until it
  expires)

### `foliwake migration commit`

Release the reviewed preview of new code: code and pages go live as one site release (core migration.commit)

- `--expect <value>`: the reviewed preview and its code, sr_…@cd_… (`site status` prints them)
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--sequence <value>`: deployment ordering, e.g. a CI run id; an older one than live code is refused
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake migration prepare [code]`

Rebuild every live page against prepared code as the preview; live is unchanged (core migration.prepare)

- `--add <value>`: pages that are not live and join the site with it (comma-separated IDs)
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--remove <value>`: live pages that leave the site with it (comma-separated IDs)
- `--rev <value>`: the commit the code was prepared from, recorded with the preview
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake next init`

Set up Foliwake pages in this Next.js app (runs `npx @foliwake/next init`)

### `foliwake operation cancel [id]`

Ask a long operation to stop: a queued one stops at once, a running one when it can (core operations.cancel)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake operation get [id]`

One long operation: its state, stage, delivery and result (core operations.get)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake operation list`

The latest long operations of a site, newest first (core operations.list)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--limit <value>`: how many (default 50)
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake operation recover`

Check interrupted operations and try to settle them, with the engine’s interrupted work and pending cache refreshes;
never runs an operation again. A publication, rollback, unpublish or code release that stopped on its way may go live
now: it is named and asked about first (core operations.recover)

- `--allow-live <op_…,op_…>`: the interrupted changes that may go live, as the command listed them; refused when another
  one may too. It is no yes: see --yes. With --input, name them in its liveWrites
- `--break-lock`: remove a state lock left by a process that is gone (on the server: needs the engine there)
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--timings`: report the total time on stderr (one JSON line with --json); also FOLIWAKE_TIMINGS=1 (phase timings need
  the engine)
- `--wait`: also wait (bounded) for pending cache refreshes; those still pending then stay recorded and the exit status
  is 3
- `--wait-timeout <value>`: limit of --wait in seconds (default: settle delay + 90 s)
- `--yes`: do not ask about what may go live; required for that without a terminal and with --json (needless when only
  cache refreshes wait)

### `foliwake org create [id]`

Create an organisation (the installation's owner only); your account becomes its admin. Sites are then created in it
with `site create --org <id>` (core org.create)

- `--name <value>`: the name people see (default: the id)

### `foliwake org list`

The organisations you are a member of, with your role (the installation's owner sees every one; core org.list)

### `foliwake page changes`

Compare working pages (text and images) with the live site (core content.changes)

- `--changed`: list only pages that differ from the live site
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake page check`

Validate all pages and components/components.json (core content.validate)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake page replace`

Let another item of its source feed a published page (e.g. a Drive file deleted and uploaded again): the page keeps its
ID, address, live version and history. Shows the plan and asks first; preview and live are unchanged until the next sync
and preview/publish (core sources.replacePage)

- `--path <value>`: the path of the page that is live or in preview
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--with <value>`: the native ID of the source item that should feed it (a Drive file ID; `source sync --json` lists
  the items' native_id)
- `--yes`: do not ask; required without a terminal and with --json

### `foliwake page unpreview`

Remove a page from the preview, live untouched: a page that is not live leaves the preview, a live page shows its live
version there again. Refused when the preview is not the one you expected (core channels.unpreview)

- `--expect <value>`: the preview site release you saw (sr_…, as `site status` shows it); refused when the preview is
  another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-preview`: expect the preview as it is now (read once, before the request)
- `--path <value>`: the path of the page in the preview
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--wait-timeout <value>`: limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s);
  still pending then: exit 3, `operation recover` finishes it

### `foliwake page unpublish [pages]`

Remove pages from the live site. Asks first. Refused when live is not the release you expected (core channels.unpublish)

- `--accept-omissions`: agree to leave out the rows named in the review (required with --yes if any are omitted)
- `--all`: show all changes and omitted rows
- `--expect <value>`: the live site release you saw (sr_…, as `site status` shows it); refused when live is another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-live`: expect the live release as it is now (read once, before the request)
- `--redirects`: include the redirect table, in one release with the named pages
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--wait-timeout <value>`: limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s);
  still pending then: exit 3, `operation recover` finishes it
- `--yes`: do not ask; required without a terminal and with --json

### `foliwake project preview [paths]`

Preview this project's pages on its site's server (a folder linked with site create / site link)

- `--page <value>`: also refresh this page ID from the server copy
- `--redirects`: include the redirect table, alone when no pages are named
- `--verbose`: when the server does not take the pages: also the attempt and the engine's own text

### `foliwake project publish [paths]`

Publish the pages your last preview changed (or the pages of the given files and folders) to live

- `--accept-omissions`: agree to leave out the rows named in the review (required with --yes if any are omitted)
- `--all`: show all changes and omitted rows
- `--expect <value>`: the preview release you reviewed (sr_…); default: the one the last `foliwake preview` here made
- `--page <id|address>`: publish this page: its id, or its address in the preview (may be given several times)
- `--redirects`: include the redirect table, alone when no pages are named
- `--with-code`: also release the preview's new site code (styles, scripts, blocks), in one release with the pages
- `--yes`: do not ask (scripts)

### `foliwake project unpublish [paths]`

Take the pages of the given files and folders off live

- `--expect <value>`: the live release you saw (sr_…); default: live as it is now
- `--yes`: do not ask (scripts)

### `foliwake redirects check`

Check the server's selected source tables against a release. Exit 1 for a refused table.

- `--all`: show every row in text as well as in JSON
- `--channel <value>`: which release to use (default preview)
- `--exit-code`: exit 2 if an accepted table leaves rows out
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake redirects list`

List released rules or compare live with preview.

- `--all`: show every row in text as well as in JSON
- `--changes`: show additions, replacements and removals
- `--channel <value>`: which release to use (default preview)
- `--exit-code`: exit 2 if --changes finds any matching changes
- `--find <value>`: match part of the source or destination, case sensitive
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake redirects test [address]`

Test paths against a release or ask the site directly. Hosts, queries and fragments are dropped.

- `--channel <value>`: which release to use (default preview)
- `--column <value>`: the CSV column heading
- `--exit-code`: exit 2 if any tested address returns 404
- `--file <value>`: one address per line or a CSV file with commas or semicolons
- `--missing <value>`: write distinct missing paths to a new CSV file
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--url <value>`: ask this origin directly with HEAD (first 100 only), without following redirects

### `foliwake release diff`

How the current preview differs from live, before you publish it: first what pages would lose, then the pages that are
new, changed, moved or only on live, with their pictures and files, and how to publish. Changes nothing. Exit 1 when it
could not be compared, or only in part (core channels.changes)

- `--exit-code`: exit 2 when everything was compared and there are warnings (default: exit 0 then)
- `--page <address|id>`: only this page: its address in the preview or on live (/lessons/signs), or its id
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake release rollback [to]`

Restore earlier code, pages and redirects in a new live release. Without a release ID, go one step back (undo the latest
change to live: the release live before it), after showing what changes and asking. With a release it asks too. Refused
when live is not the release you expected (core channels.rollback)

- `--all`: show every row in text as well as in JSON
- `--expect <value>`: the live site release you saw (sr_…, as `site status` shows it); refused when live is another one
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--latest-live`: expect the live release as it is now (read once, before the request)
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--wait-timeout <value>`: limit of the wait for this write's cache refresh, in seconds (default: settle delay + 30 s);
  still pending then: exit 3, `operation recover` finishes it
- `--yes`: do not ask; required without a terminal and with --json (one step back with --json and without it: the plan)

### `foliwake servers`

List the Foliwake servers this computer is signed in to; * marks the default

### `foliwake servers use [server]`

Make a signed-in server the default of commands that name no server

### `foliwake site adopt`

Bind an existing bucket and its state to a configured site; publishes nothing (core sites.adopt)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site create [id]`

Create this project's site on your Foliwake server (core sites.create; admin)

- `--code` / --no-code: send the last commit for release 1 (--no-code: release 1 waits for the first code prepare)
- `--org <value>`: the organisation (default: the only one where you may create sites; several: asked in a terminal,
  refused without one)
- `--relink`: replace the link of this folder (.foliwake/connection.json) to another server or site without asking
- `--repository <value>`: where the code lives, e.g. https://github.com/acme/mytest (the server checkout's origin;
  default: this folder's Git origin as an https:// address; `none`: no repository yet)
- `--skip-settings`: create the site even when it cannot take every setting of foliwake.config.json (they are listed);
  default: refused before anything is created

### `foliwake site delete`

Delete a site from the server (an admin of its organisation): its settings and history go, its state and checkout are
set aside, its bucket is kept for the operator to empty. Refused while it works, has live pages (unless --force) or
memberships, invitations or CI keys name it (core sites.delete)

- `--confirm <value>`: the site id, typed again: confirms without a question (needed without a terminal and with --json)
- `--force`: delete a site whose live release has pages (they stop being served)
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site edit`

Edit a stored site's settings in $VISUAL or $EDITOR; saved only if nobody changed the site meanwhile (core sites.update)

- `--expect <value>`: the revision you saw (`site show`); default: the one opened in the editor
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site history`

Who changed a stored site's settings, when, and which settings (core sites.history)

- `--limit <value>`: how many changes, newest first (default 20)
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site link [id]`

Link this project folder to an existing site on your Foliwake server (developer or admin)

- `--relink`: replace the link of this folder (.foliwake/connection.json) to another server or site without asking

### `foliwake site list`

Configured sites with hosts, repositories and bindings (core sites.list)

### `foliwake site preview-token`

A site's preview token, for an app that reads preview (HTTP Basic, user preview); site admins only, and every answer is
written to the audit log without the value (core sites.previewToken)

- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site reset-storage`

Recreate a site's storage in one action: archive its state, delete its objects in its own bucket, bind both again,
prepare its code (release 1) and sync its sources. Publishes nothing: live is EMPTY (no pages) until you publish again.
Prints the plan first and asks for the site id (the installation's owner only; core sites.resetStorage)

- `--confirm <value>`: the site id, typed again: confirms the reset without a question (needed without a terminal and
  with --json)
- `--dry-run`: print the plan (what is lost, what is done) and change nothing
- `--rev <value>`: the commit to prepare again (default: the commit live code came from, else HEAD)
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site set [path] [value]`

Change one setting of a stored site, only if nobody changed the site since it was read (core sites.update)

- `--expect <value>`: the revision you saw (`site show`); default: the one read just before the change
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--unset`: remove the setting instead of setting it

### `foliwake site show`

A site's stored settings and their revision, on a server that keeps its sites in a database (core sites.get)

- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site status`

Live, preview, code and pending work at a glance (core sites.status)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake site unlink`

Remove this project folder's link to its site (.foliwake/connection.json); the server is not changed

- `--force`: also remove a .foliwake/connection.json this version cannot read

### `foliwake source add`

Adds a content source to a site: checks it first (settings, credentials, connection, files and their addresses), then
saves it after a confirmation; nothing is fetched (core sources.probe, sources.add)

- `--allow-private-host <value>`: a host on a private network the source may reach, e.g. a Drupal inside the server's
  network (operator.allowPrivateHosts; the installation's owner only; repeatable)
- `--base-url <value>`: Drupal: the site address
- `--basic-password <value>`: Drupal: the credential name of its password
- `--basic-user <value>`: Drupal: the credential name of a read-only user name (HTTP Basic)
- `--branch <value>`: Git: the branch (default main)
- `--check-only`: check and print, save nothing
- `--display-name <value>`: the name the dashboard shows
- `--folder <value>`: Google Drive or Google Docs: the folder link or ID
- `--force`: save even when the connection check fails
- `--id <value>`: the new source id (lower case, digits, "-")
- `--identity <value>`: Google Drive: file-id (default; renames keep the page) or front-matter
- `--key <value>`: Google Drive or Docs: the credential name of the service-account key (default GOOGLE_SA_KEY)
- `--language <value>`: Drupal: a language code, the default first (repeatable)
- `--list-title <value>`: Drupal: the heading of the article list page, per --language in the same order (repeatable)
- `--mappings <value>`: a JSON file with path mapping rules (default: each file names its address)
- `--owns <value>`: a path the source owns, such as /lessons or "=/" (repeatable)
- `--page <value>`: Google Docs: &lt;document link or ID&gt;=&lt;page path&gt;, one published page (repeatable)
- `--plugin <value>`: the connector
- `--repository <value>`: Git: the https address of the repository
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--subfolder <value>`: Google Drive or Git: the folder inside that holds the pages
- `--token <value>`: Git: the credential name of a read-only token (private repository)
- `--yes`: save without asking (scripts)

### `foliwake source adopt-pages [source]`

Let a source take over published pages that no source owns yet (published by an earlier configuration: one folder), at
paths it owns; preview and live are unchanged (core sources.adoptPages)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake source check`

Checks content sources without changing anything: settings, credentials, the connection and, with --listing, the files
and the page addresses they would get; a saved source (--source) or a new one described with the flags of `source add`
(--id …) (core sources.probe)

- `--allow-private-host <value>`: a host on a private network the source may reach, e.g. a Drupal inside the server's
  network (operator.allowPrivateHosts; the installation's owner only; repeatable)
- `--base-url <value>`: Drupal: the site address
- `--basic-password <value>`: Drupal: the credential name of its password
- `--basic-user <value>`: Drupal: the credential name of a read-only user name (HTTP Basic)
- `--branch <value>`: Git: the branch (default main)
- `--display-name <value>`: the name the dashboard shows
- `--folder <value>`: Google Drive or Google Docs: the folder link or ID
- `--id <value>`: the new source id (lower case, digits, "-")
- `--identity <value>`: Google Drive: file-id (default; renames keep the page) or front-matter
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--key <value>`: Google Drive or Docs: the credential name of the service-account key (default GOOGLE_SA_KEY)
- `--language <value>`: Drupal: a language code, the default first (repeatable)
- `--list-title <value>`: Drupal: the heading of the article list page, per --language in the same order (repeatable)
- `--listing`: also list the files and their page addresses (slower: reads the whole source)
- `--mappings <value>`: a JSON file with path mapping rules (default: each file names its address)
- `--max <value>`: at most this many files in the listing (default 500)
- `--owns <value>`: a path the source owns, such as /lessons or "=/" (repeatable)
- `--page <value>`: Google Docs: &lt;document link or ID&gt;=&lt;page path&gt;, one published page (repeatable)
- `--plugin <value>`: the connector
- `--repository <value>`: Git: the https address of the repository
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--source <value>`: one source of the site (default: every enabled source)
- `--subfolder <value>`: Google Drive or Git: the folder inside that holds the pages
- `--token <value>`: Git: the credential name of a read-only token (private repository)

### `foliwake source list`

The site's content sources: plugin, owned paths and selected snapshot (core sources.list)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake source mappings check`

Dry run of a source's path mappings over the documents it already has (the selected snapshot, or a working folder's
files): each document's page path now and with the rules, unmatched files and problems; reads no upstream and changes
nothing (core sources.mappingsCheck)

- `--file <value>`: check the rules in this JSON file (a list of rules) instead of the configured ones; needs --source
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--source <value>`: only this source (default: every source with path mappings)

### `foliwake source pending`

Edits waiting in the content sources that the selected snapshots do not have: a read-only check, nothing is fetched into
a snapshot or stored (core sources.pending)

- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--source <value>`: content source id of the site (see `source list`; default: every source)

### `foliwake source plugins`

Registered content-source plugins, their versions and the planned catalog (core sources.plugins)

### `foliwake source remove [source]`

Take a disabled source with a remote upstream out of a site for good: it leaves the settings and the preview, and the
server frees its files about a week later. It cannot be undone. Shows the plan first and asks for the source's id, makes
a preview of every page and lets the server compare it; it never publishes. Run it again after an interruption: it goes
on. Exits 1 when it is blocked, failed or not finished (core sources.removePlan, sources.remove)

- `--confirm <value>`: the source id, typed again: agrees to the plan without a question (needed without a terminal). It
  counts once: after lost removals were written back, or when the plan changed, the command stops
- `--dry-run`: print the plan (what goes, what stays, what blocks it), change nothing
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)

### `foliwake source sync`

Read content sources into private snapshots and select them; preview and live are unchanged (core sources.sync)

- `--code <value>`: the prepared code of a migration: read and check the sources against it instead of live code
- `--full`: read every item of the source again (no incremental sync: unchanged items are not kept from the selected
  snapshot)
- `--input <value>`: raw JSON for the full operation input; overrides the other input flags
- `--site <value>`: site id (default: the site this folder is linked to, else the only site on the server)
- `--source <value>`: content source id of the site (see `source list`; default: every enabled source)
- `--timings`: report the total time on stderr (one JSON line with --json); also FOLIWAKE_TIMINGS=1 (phase timings need
  the engine)
- `--verbose`: also print codes, snapshots, attempts and the engine's technical text (for support)

### `foliwake update`

Update this CLI to the latest @foliwake/cli on npm (a server in Docker: `foliwake docker update`)

- `--check`: only say the installed and latest versions and the command it would run
- `--yes`: run the update without being asked (needed without a terminal)

### `foliwake whoami`

Show the server, who this command acts as and what it may do (core whoami)

<!-- commandsstop -->

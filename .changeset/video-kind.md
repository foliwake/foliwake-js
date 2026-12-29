---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
'@foliwake/site-check': minor
'create-foliwake': patch
---

Videos (`.mp4`) in the media catalog, for a server whose engine knows them.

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

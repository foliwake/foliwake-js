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
  off is refused at once. `asset add` notes an index after the pictures, with the `ffmpeg` command that moves it, and
  pictures that are not H.264.
- `asset ls --type video`, `show`, `fetch`, `push`, `status`, `export`, `import` and `release diff` know videos, and
  `foliwake dev --remote` passes them on with byte ranges.
- `foliwake preview` sends the `.mp4` files of `content/`, and leaves them out, named, when the server does not say that
  it knows videos. A large one stops the preview on a site that does not allow videos, as other kinds do.
- `foliwake asset push` sends the large `.mp4` files of the folder and writes pointers for them. It ends with exit code
  1 when the site does not take them; before, it left them alone.
- The refusal of a kind of files that the site does not allow has the whole command to allow it, with the kinds the site
  allows already, when your sign-in may read them.
- `@foliwake/site-check`: a `file` field of a model may name the kind `video`.
- `@foliwake/core-contract`: `media.list` takes the kind `video`.
- `create-foliwake`: the skill for coding agents names `.mp4` files.

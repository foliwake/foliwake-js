---
'@foliwake/cli': minor
'create-foliwake': minor
---

`foliwake asset`: an `.svg` file is a picture of the media catalog, as with a Foliwake engine that knows SVG pictures.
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

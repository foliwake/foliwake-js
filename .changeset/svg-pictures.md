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
  with the line. Of several files, every refused one is named at once, and `asset add` then sends nothing. That holds
  for a broken video among them too, where the other files went on before.
- A server that is older than SVG pictures is named as such, once. Nothing becomes a download by itself.
- `asset export` and `import` of earlier versions stop at a catalog with an SVG picture (`no usable "kind"`): update
  the command, and every Foliwake engine of the site, before the first one.
- An `import` of some hundred files no longer ends at the server's limit of requests (`RATE_LIMITED`): while one upload
  waits for it, the others of the account wait too.
- create-foliwake: the agent skill says how a page shows an SVG.
- `@foliwake/cli` now depends on `saxes` (ISC), the XML parser of the engine's check.

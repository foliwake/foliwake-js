---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

The media catalog takes files of any type. `foliwake asset add manual.pdf --as manuals/engine` makes a download of it; an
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

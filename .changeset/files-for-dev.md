---
'@foliwake/cli': minor
---

Linked files of the media catalog while you develop.

- `foliwake asset fetch --item <name>` puts the file into the cache of this computer as well as into your folder. That
  is where `foliwake dev` of the engine looks for a file that is too large for it to download by itself. A file that is
  already in the cache or in your folder is not downloaded again, and the same file in your folder is no error any more;
  `--json` says with `written` whether it was written now. A different file there is still never written over.
- `foliwake dev --remote` passes on the recordings, data files, indexed files and downloads of the deployed site, not
  only its pictures. These files are passed on as they come, of any size, with byte ranges, and an answer that does not
  fit the request is refused; pictures are sent whole, up to 32 MiB, as before.
  Files and pictures under the asset prefix of a site (`/news/_fw/media/…`) come through too.
- `foliwake asset add`, `show` and `restore` print the link of a file that is no picture, `[title](asset:<name>)`, instead
  of saying that pages cannot link it yet; `--json` has it as `reference`, which is never `null` now, also in the answer
  of `restore`. The server needs an engine that links such files; an older one refuses the page.
- An answer of the media catalog with a SHA-256, an extension or a name that no file can have is refused before anything
  uses it.
- `asset fetch --item` and `asset fetch --beside` clone the cached file where the file system can, so that it takes no
  room twice. Ctrl-C removes an unfinished download from the cache too.

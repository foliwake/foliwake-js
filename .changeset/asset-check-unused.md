---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

Two commands that look and change nothing. `foliwake asset check` tells whether every `asset:` name in the working files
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

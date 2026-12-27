---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake asset export <folder>` saves the pictures of a site's media catalog as files, with a list of their names, titles,
alt texts, tags and former names (`_media.json`): a backup outside the server. `--under` takes one folder of the catalog,
`--all-versions` the earlier versions too. Every file is checked against the SHA-256 of the catalog; a second run fetches
only what is not there, and a file that the export did not write is never replaced.

`foliwake asset import <folder>` puts them into the media catalog of a site under the same names. It shows a plan first and
asks (`--yes`, `--dry-run`). What is there stays as it is without `--new-versions` or `--set-texts`; a run that was stopped
is finished by the next one.

The core contract follows the engine: `media.uses`, `withoutAlt` and `order` of `media.list`, `versions` of
`media.resolve`.

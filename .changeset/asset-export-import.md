---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake asset export <folder>` copies the current pictures of a site's media catalog into a new folder, with a list of
their names, titles, alt texts, tags and former names. The folder gets its name when every picture was read again and is that of the
catalog; `--accept-missing` finishes without pictures the server lost. `foliwake asset import <folder>` adds them to the media catalog of a site under the same names, after a plan and a
question (`--dry-run`, `--yes`). It leaves the items of the site as they are.

The core contract follows the engine: `media.uses`, `withoutAlt` and `order` of `media.list`, `versions` of
`media.resolve`.

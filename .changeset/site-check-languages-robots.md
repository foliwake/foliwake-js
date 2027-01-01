---
'@foliwake/site-check': minor
---

`site.yaml`: `languages` with `folders` or `endings` is accepted and checked by the engine's own code: the paths, the
language tags from their ISO lists, the tag that is named twice, and `default`. Before, the check refused `languages`
as an unknown key. `parseSiteConfig` returns the settings as `languages`; the field is absent without the key.

`robots.txt` at the root of the site code is a file of the code release (`CODE_ROOT_FILES`): it is listed among the
captured files, and one that is longer than 512,000 bytes or no UTF-8 text is refused (`ROBOTS_FILE_INVALID`). Before,
the file was not read at all.

Both are the rules of the engine from 1 January 2027 on. Update every server that publishes the site first: an older
engine refuses `languages` in `site.yaml`, and leaves `robots.txt` out of the code release without a word.

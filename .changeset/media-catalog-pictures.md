---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake asset` puts pictures into the site's media catalog: `asset add` gives a picture a name (its path below
`content/`, or `--as`) with a title, an alt text and tags, and `--update` makes a file the new version of an item;
`asset ls`, `show`, `mv` and `tag` list, show, rename and tag items, all with `--json`; `asset push --images` adds every
picture of the content folder. Data files keep their pointers. Pages cannot name an item yet. Needs a server whose
engine has the core procedures `media.*`; an older one is named as such.

---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake source remove <id>` takes a paused content source whose pages are off live out of a site for good. It shows the
plan of the server first (`--dry-run`: only that) and asks for the id of the source, or takes `--confirm <id>` without a
terminal. Then it removes the source, makes a preview of every page and lets the server compare it; it never publishes.
Run again after an interruption, it does only what is left. It needs a Foliwake server whose engine has the removal of
sources; an older one is named as such.

`@foliwake/core-contract` has the query `sources.removePlan`, the mutation `sources.remove` and their error codes, the
code `CODE_SETTINGS_CHANGED`, and `retired` in the answer of `sources.list`.

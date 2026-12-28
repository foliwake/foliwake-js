---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake release diff` shows before a publication how the current preview differs from live: first the pages that would
lose pictures or files, then every page that is new, changed, moved or only on live, with its pictures and files by name
and version, what happens to new code, and the `publish --expect` command for exactly this preview.

- `--page <address or id>` shows one page alone. `--json` has everything, with stable codes.
- Exit 0 when everything was compared, 1 when not or only in part; with `--exit-code`, 2 when there are warnings.

It needs a server whose engine answers `channels.changes` with `detail`; an older one is named as such.

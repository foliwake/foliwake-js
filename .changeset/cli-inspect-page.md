---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake inspect page <path|id:page-id> …` shows what up to five pages use in storage: the release record, the body,
stored image copies and data files, with keys, sizes, whether each file is there, and what changed since the release
before (`--diff`). It reads names, sizes and records only and changes nothing; the site's admins may run it. `--at`
opens an earlier live release, `--preview` the preview, `--json` prints the whole document. A missing file or a partial
answer is an answer: the exit code is 0, and what could not be read is said to be unreadable, never missing. Needs a server with `sites.storageGraph`.

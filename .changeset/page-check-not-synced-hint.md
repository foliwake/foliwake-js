---
"@foliwake/cli": patch
"create-foliwake": patch
---

`SOURCE_NOT_SYNCED` (for example `foliwake page check` on a new site, before anything was previewed) now says what
to run next: `foliwake preview` sends a project folder's pages to the server and checks them (`page check` then
checks what was sent), `foliwake dev` checks them on this computer, and other sources are read with
`foliwake source sync`. The site README of create-foliwake says the same for `page check` in a linked folder.

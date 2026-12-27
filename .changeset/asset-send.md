---
'@foliwake/cli': minor
---

`foliwake asset send` sends draft pictures that were approved together. `--save <file>` writes a list of the drafts that are
new or different, or of those named, with what each replaces and the pages that use it, and sends nothing. `--list <file>`
checks the list against the drafts, the catalog and the pages, shows the plan and asks, then sends exactly the list; when
one picture is not as listed, nothing is sent. Without a terminal `--dry-run` prints the SHA-256 of the list, and
`--approved` takes it. After a stop the same command sends the rest.

`foliwake asset drafts` prints the command that lists them when two or more drafts can be sent.

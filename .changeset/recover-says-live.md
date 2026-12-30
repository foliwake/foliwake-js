---
'@foliwake/cli': minor
---

**BREAKING** `foliwake operation recover` can bring a publication, rollback, unpublish or code release live that stopped on
its way, and did so without a word. It now names each one (its pages, release or commit, when it began, and whether
redirects go with it) and asks in a terminal. Without a terminal, or with `--json`, it needs `--yes` for that; else it
finishes nothing, prints the list and the full command with `--yes`, and exits 2.

Scripts, timers and deploy jobs that run it for cache refreshes alone go on without `--yes`, as long as nothing may go
live. Add `--yes` where an interrupted change should go live without anybody looking at it.

A yes is for the list that was shown: when another change stops meanwhile, it is asked about again. With a server that is
older than this question the command works as before, and says that it cannot tell what may go live.

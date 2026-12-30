---
'@foliwake/cli': minor
---

**BREAKING** `foliwake operation recover` can bring a publication, rollback, unpublish or code release live that stopped
on its way, and did so without a word. It now names each one (its pages, release or commit, when it began, and redirects
as far as the server names them) and asks in a terminal. Without a terminal, or with `--json`, it needs `--yes` for
that; else it settles nothing, prints the list and a full command, and exits 2.

The printed command names the listed changes with the new `--allow-live <id>,<id>`: when another one may go live by the
time it runs, it is refused with the new list.

Scripts, timers and deploy jobs that run it for cache refreshes alone go on without `--yes`, as long as nothing may go
live. Add `--yes` where an interrupted change should go live without anybody looking at it.

A yes is for the list that was shown: when another change stops while the command runs, it is asked about again. With a
server that is older than this question the command works as before, and says that it cannot tell what may go live; with
`--allow-live` it refuses, because such a server cannot keep to the named changes.

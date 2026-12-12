---
"@foliwake/cli": minor
---

`foliwake release rollback` without a release is one step back: it undoes the latest change to live, as the
dashboard's Undo does. The server picks the release that was live before the current one (`channels.rollbackChanges`
with `before`), the command shows what changes (each page Changed, Back, Off or Moved, the shared header or footer,
the code), then asks in a terminal; `--yes` acts without asking (required without a terminal), and `--json` without
`--yes` prints the plan and changes nothing. A second step back after a rollback undoes that rollback. The rollback
expects the live release the plan was read for, so it is refused when live changes in between. With a release
(`release rollback sr_… --expect sr_…`) the command works as before.

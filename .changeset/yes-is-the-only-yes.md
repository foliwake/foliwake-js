---
'@foliwake/cli': minor
---

**BREAKING** `foliwake release rollback <release>`, `code rollback`, `page unpublish`, `account keys revoke` and
`credential rm` acted at once, also with `--json`. They now ask in a terminal, and need `--yes` without one or with
`--json`; else they change nothing and exit 2. Add `--yes` to scripts that run them.

These still do not ask, since pipelines run them or they can be taken back: `code deploy`, `code release`,
`migration commit`, `branch update`, `branch delete`, `code prepare` (which makes the first release of a new site),
`page unpreview`, `asset trash` and `operation cancel`.

**BREAKING** `publish` and `project unpublish` exit 2 instead of 1 when nobody agreed: without a terminal and `--yes`,
and with `--yes` alone where there is new code. With `--json`, `source add` and a refusal for a missing `--yes` or
`--confirm` exit 2 too, instead of 1.

`--yes=false`, `--yes=0` and any other value counted as a yes. `--yes` with a value is now refused by every command.

Questions are written to stderr. A command whose stdout goes into a pipe or a file asks in the terminal, where most
commands refused. `foliwake docker …` and `foliwake create` go on asking on stdout, and only when that is a terminal.
`--interactive` no longer asks where there is no terminal. `login --json` never asks for the server.
With `--json`, `page replace`, `site delete` and `site reset-storage` no longer ask; they need `--yes` or `--confirm`.

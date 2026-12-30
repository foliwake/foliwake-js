---
'@foliwake/cli': minor
---

**BREAKING** `foliwake release rollback <release>`, `code rollback`, `page unpublish`, `account keys revoke` and
`credential rm` acted at once, also with `--json`. They now ask in a terminal, and need `--yes` without one or with
`--json`; else they change nothing and exit 2. Add `--yes` to scripts that run them.

With `--json`, `page replace`, `site delete` and `site reset-storage` no longer ask in a terminal, where the question
was mixed into the answer: they need `--yes` or `--confirm`. A command that is refused for this exits 2 with `--json`
too.

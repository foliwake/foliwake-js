---
"@foliwake/cli": minor
---

`foliwake` says at the end of a command, in one line on stderr, when npm has a newer `@foliwake/cli`, and when a
server the command called speaks another core API version (`GET /api/version`) than the CLI: update the CLI, or
update the server. The checks run in the background at most once a day (per server), send nothing about you, and
are off with `--json`, without a terminal, in CI, with `FOLIWAKE_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER`.

New `foliwake update`: updates a global install with the package manager that made it (npm, pnpm, Yarn, Bun; never
with sudo), after showing the command and asking (`--yes` without a terminal); `--check` only reports, `--json`
answers `{ current, latest, method, command, updated }`. A project dependency or an `npx` run gets the command to
run instead.

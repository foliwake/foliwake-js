---
"@foliwake/cli": minor
---

`foliwake` can say at the end of a command, on stderr, when npm has a newer `@foliwake/cli`, and when a server that
the command sent a core operation or `foliwake asset` request to speaks another core API version (`GET /api/version`)
than the CLI: update the CLI, or update the server. The answers come from checks made in the background, at most once
per UTC day for npm and for each server while the settings folder can be written, and are shown from the next command
on. The checks send no token, cookie or user agent. They are off with `--json` or `FOLIWAKE_CONTENT_TYPE=json`,
without a terminal, when `CI` or a common CI service variable is set, with `FOLIWAKE_NO_UPDATE_CHECK=1` or
`NO_UPDATE_NOTIFIER`.

New `foliwake update`: on macOS and Linux it can update a globally npm-installed copy of `@foliwake/cli`, without sudo
and after showing the command and asking (`--yes` without a terminal). npm runs as an absolute executable in its
global install, not in the current folder, and only when it names the global folder this CLI is in. The update counts
as done only when the new version is read back from that folder. Global installs of pnpm, Yarn and Bun, npm on other
systems (Windows included), project dependencies and `npx` runs get the command to run, or an explanation where there
is none to name, and nothing is changed. `--check` only reports; `--json` answers
`{ current, latest, method, command, updated, installed }`.

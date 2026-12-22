---
"@foliwake/cli": minor
---

`foliwake` can say at the end of a command, on stderr, when npm has a newer `@foliwake/cli`, and when a server the
command sent a request to speaks another core API version (`GET /api/version`) than the CLI: update the CLI, or update
the server. The answers come from checks made in the background, each at most once a day while the settings folder
can be written, and are shown from the next command on. The checks send no token, cookie or user agent. They are off
with `--json` or `FOLIWAKE_CONTENT_TYPE=json`, without a terminal, when `CI` or a common CI service variable is set,
with `FOLIWAKE_NO_UPDATE_CHECK=1` or `NO_UPDATE_NOTIFIER`.

New `foliwake update`: updates a global install of npm, pnpm, Yarn 1 or Bun that it recognises, with that package
manager found as an absolute executable and only when it names the same global folder (never with sudo), after
showing the command and asking (`--yes` without a terminal). It counts as updated only when the new version is read
back from that folder. `--check` only reports; `--json` answers `{ current, latest, method, command, updated,
installed }`. A project dependency, an `npx` run or an install it does not recognise gets the command to run instead.

---
'@foliwake/cli': minor
---

`foliwake page check` in a project folder (`foliwake.config.json`) that is not linked to a site now checks that project.
Before, it checked a site of the server you were signed in to, and its pass said nothing about your pages.

- Without the engine on this computer, the check runs the engine in Docker, as `foliwake dev` does. Without Docker it
  fails and never uses a server instead. It also refuses folders that the container would not see. `--json` prints one
  object in every case; when nothing was checked, its `error.code` is `PROJECT_NOT_CHECKED`.
- **BREAKING**: other commands for one site (`site status`, `page unpublish`, `source sync` and so on) stop in such a
  folder instead of using your default server, also with `--site`. Link the folder with `foliwake connect`, or name the
  server: `foliwake site status --site docs` becomes
  `foliwake site status --site docs --server https://foliwake.example` (or set `FOLIWAKE_SERVER`). Linked folders,
  `--server` and `FOLIWAKE_SERVER` work as before.
- Commands that go to a server name the server on stderr, and for one site the site and what chose them, also with
  `--json`.

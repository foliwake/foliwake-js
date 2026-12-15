---
'@foliwake/cli': minor
---

`foliwake page check` in a project folder (`foliwake.config.json`) that is not linked to a site now checks that project.
Before, it checked a site of the server you were signed in to, and its pass said nothing about your pages.

- Without the engine on this computer, the check runs the engine in Docker, as `foliwake dev` does. Without Docker it
  fails and never uses a server instead.
- **BREAKING**: other commands for one site (`site status`, `page unpublish`, `source sync` and so on) stop in such a
  folder instead of picking a site of the server you are signed in to. Link the folder with `foliwake connect`, or pass
  `--server`. Linked folders, `--server` and `FOLIWAKE_SERVER` work as before.
- Every command that goes to a server names the server, the site and what chose them, on stderr.

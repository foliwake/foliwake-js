---
'@foliwake/cli': patch
---

`foliwake docker install` no longer looks as if it hangs: the download of the images shows docker's progress in a
terminal, and every longer step of the `docker` commands is named before it starts and counts the seconds. A log gets
plain lines. The images of Varnish and Jaeger are downloaded in the same visible step, also by `docker update` and
`docker configure`, and `foliwake dev` and `foliwake page check` show the download of their image too.

The question "Install?" is gone: the install starts after the last answer (`--yes` is still accepted). Ctrl-C during a
download leaves no settings of a new instance behind. `docker update` and `docker configure` keep the new settings only
once the new server runs; until then a failure or Ctrl-C puts the previous ones back. Ctrl-C during `docker backup` and
`docker restore` ends the work and removes the helper container.

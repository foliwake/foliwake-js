---
'@foliwake/cli': minor
'foliwake': minor
---

`npx foliwake` is enough for the whole quickstart, with Docker as the only other requirement.

- `foliwake docker install | list | status | start | stop | restart | logs | link | update | backup | restore |
  configure | remove | exec` now ship in the CLI: they drive this computer's own `docker` and `docker compose`
  (Compose 2.24 or later) and need no engine checkout. They are the engine's commands, moved here: the same
  flags, texts, settings folder (`~/.config/foliwake/docker/<name>/`) and labels, so instances installed by
  either are the same.
- `docker install` no longer asks for the image: it uses `ghcr.io/foliwake/foliwake:main` and names it in the
  «Ready» line; `--image` still pins a tag, digest or local build.
- `foliwake dev` without `--remote` works without the engine on this computer: it runs the engine's own `dev` in a
  throwaway container of the Foliwake image (the image of the Docker instance the folder is linked to, or of the
  only one; `--image` names another). The folder is mounted at the same path, the port is published on
  127.0.0.1 only, the container runs as you and gets none of your environment. `--watch`, `--watch-polling`,
  `--config`, `--site` and `--content` are passed to it. It needs an image whose engine reads
  `FOLIWAKE_DEV_LISTEN_HOST`.
- Commands that need the engine now say how to run them in a Foliwake server in Docker:
  `foliwake docker exec -- <command>`.

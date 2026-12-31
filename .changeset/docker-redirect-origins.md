---
'@foliwake/cli': patch
---

The Compose file that `foliwake docker` writes names `FOLIWAKE_REDIRECT_ORIGINS`, as the Compose file of the engine
does. The server got a line of your own in the instance's `.env` before too; the README now says when the variable is
needed (a Cloudflare Worker or a reserve origin beside the server) and how to write it. `docker update` or
`docker configure` writes the new file.

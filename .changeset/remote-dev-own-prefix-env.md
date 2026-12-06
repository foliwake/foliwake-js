---
"@foliwake/server": patch
"@foliwake/cli": patch
---

A config file may no longer name one of Foliwake's own variables as a credential. `foliwake dev --remote`
(`foliwake.remote.json` and `--remote-auth-env`) and the `@foliwake/server` config (`passwordEnv`,
`privateKeyEnv`, the hook's `secretEnv`, also of `@foliwake/next`'s revalidate handler) now apply the engine's
rule: a variable the engine reads for itself, such as `FOLIWAKE_TOKEN` (the CI key), `FOLIWAKE_ADMIN_TOKEN` or
`FOLIWAKE_AUTH_SECRET`, is refused before anything is read or sent, with a message that says to use a variable
of the site's own instead (for example `MYSITE_PREVIEW_PASSWORD`). Before, a cloned repository's
`foliwake.remote.json` could name `FOLIWAKE_TOKEN`, and `foliwake dev --remote` sent its value as the Basic
password to the origin the same file names. The site credential defaults (`FOLIWAKE_PREVIEW_TOKEN`,
`FOLIWAKE_STORAGE_*`, `FOLIWAKE_S3_*`) and a site's own `FOLIWAKE_` names (`FOLIWAKE_LIVE_PASSWORD`,
`FOLIWAKE_HOOK_SECRET`) are still accepted.

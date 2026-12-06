---
"create-foliwake": patch
"@foliwake/cli": patch
---

`foliwake create` checks the site id before anything is written. A site that a server creates needs an id of at
most 12 lowercase letters, digits and single inner hyphens, starting with a letter. When the folder name does not
fit, the folder keeps its name and create suggests an id cut at a hyphen (`foli-test1-site` → `foli-test1`): in a
terminal it asks you to confirm it or type another; without a terminal it stops before writing any file and names
the `--site <id>` to pass. `foliwake connect` → "Create a new site" asks for a valid id the same way, and
`connect --create` and `site create` refuse an invalid id before signing in, with a suggestion. Client and server
use the same rule.

The "Next:" steps that create prints, and the generated README, now say `npm i -g foliwake` and
`foliwake dev --watch` (the local preview runs the engine in Docker) instead of `npm i -g @foliwake/cli` and an
engine CLI that is "not public yet". When a folder has no Git commit yet, `connect` says plainly what to run so a
new site gets its code.

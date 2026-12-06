---
"@foliwake/core-contract": minor
"create-foliwake": patch
"@foliwake/cli": patch
---

`@foliwake/core-contract` exports the rule of a new site's ID, generated from the engine's contract
(`rules.json`): `CREATED_SITE_ID`, `CREATED_SITE_ID_MAX`, `CREATED_SITE_ID_RULE` and `createdSiteIdProblem(id)`.
The contract is synced from the current engine, so it also lists the procedures and error codes the engine has
added since the last sync (`authors.*`, `pages.tree|list|search`, `sites.access`, `sources.enable|disable`, …);
the API version stays 1.

`create-foliwake` and `foliwake create | connect | site create` check a new site's ID with that rule instead of a
copy of their own, and say it in the server's words: "Up to 12 characters: lowercase letters, digits and single
hyphens; starts with a letter, ends with a letter or digit." The checks themselves are unchanged.

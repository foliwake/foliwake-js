---
'@foliwake/site-check': minor
'@foliwake/core-contract': minor
---

The check of site code knows two new settings of `collections/<name>.json`, as the Foliwake engine does:

- `from.documents`: the records of a collection are Markdown documents, one folder for each record and one file for each
  language.
- An output with `"format": "lookup"`: the public part of a collection, which the site answers as JSON for an app.

A Foliwake server that is older refuses code with either of them. `@foliwake/core-contract` has the collections of
previews and publications, and the withdrawal of a version. The `foliwake` command of npm has no options for them yet:
use the command of the engine, for example `foliwake docker exec <name> -- publish --collection <collection>`.

---
'create-foliwake': minor
'@foliwake/cli': minor
---

The site setting `collections` (structured content) is accepted.

- `create-foliwake --template <demo>` takes a demo whose `foliwake.config.json` has `"collections": {}` and copies the
  setting into the new project. The demo's `models/` and `collections/` are copied and checked as code. Any other
  value of `collections` is refused, as the engine refuses it.
- `foliwake connect --create` and `foliwake site create` put `collections` on the new site. A value other than `{}`
  is named before anything is created; `--skip-settings` goes without it.

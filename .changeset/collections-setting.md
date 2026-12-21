---
'create-foliwake': minor
'@foliwake/cli': minor
---

The site setting `collections` (structured content) is accepted.

- `create-foliwake --template <demo>` takes a demo whose `foliwake.config.json` has `"collections": {}` and copies the
  setting into the new project. The demo's `models/` and `collections/` are copied and checked as code. Any other
  value of `collections` is refused, as the engine refuses it.
- `foliwake connect --create` and `foliwake site create` put `collections` on the new site. It is one opt-in: a value
  other than `{}` is named before anything is created, and `--skip-settings` leaves it out whole, never as `{}`.
- They also stop before creation when a collection of the code reads `content/` under another source id than
  `content`, the id of a new site's source, and say how to align the ids. The settings are checked before anything
  is written: before the Git bundle of the code, and in a terminal before a server is asked or signed in to.
- `foliwake preview` sends the tables of collections inline, whatever their size, and `.jsonl` tables too: the
  `.csv`, `.json` and `.jsonl` files that `collections/` names for the site's source of `content/` never go by
  pointer. A pointer in place of a table is refused, as the engine refuses it.

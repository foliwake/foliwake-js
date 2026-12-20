---
"@foliwake/site-check": minor
---

The site check reads `models/` and `collections/` (structured content) and refuses the models and collections the
engine refuses, with the engine's codes (`COLLECTION_CONFIG_INVALID`, `COLLECTION_NOT_PUBLIC`), messages and JSON paths:
each file on its own, then all of them together (a collection's model exists, its mapping names fields of the model,
`ref` targets have a key and a display, outputs read public fields only). The checks are the engine's own code,
copied from it. A name that is both a reference kind (`references/<name>.json`) and a collection
(`collections/<name>.json`) is refused, as the engine does. The result of a check has the checked models and
collections (`collections`); `@foliwake/site-check/collections` is a new entry. Deriving a collection from its table
stays the engine's (`foliwake collection check`).

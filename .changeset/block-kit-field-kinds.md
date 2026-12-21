---
"@foliwake/block-kit": minor
---

The kit reads fields by `data-field-kind` (container blocks, slice S1): `items` (an object per direct
`[data-item]` child), `content` (its text, a line per child and per list item), `link` (`{ href, text }`, also each
occurrence of a repeated link field). New: `fieldKinds`, `ctx.field(name, item)`, and `ctx.list` over an `items`
field. A kind the kit does not know is the block's `error` (`BLOCK_FIELD_KIND_UNKNOWN`). Existing fields read as
before. No engine renders these kinds yet.

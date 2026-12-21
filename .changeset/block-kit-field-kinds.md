---
"@foliwake/block-kit": minor
---

The kit reads fields of container blocks by `data-field-kind`: `items` (an object per direct `[data-item]` child),
`content` (its text as lines: one per child element, one per list item), `link` (`{ href, text }`, also each
occurrence of a repeated link field). New: `fieldKinds`, `ctx.field(name, item)`, the `ItemFieldName` type, and
`ctx.list` over an `items` field. A second argument of `ctx.field` that is not a DOM element is ignored, so
`names.map(ctx.field)` works as before. A kind the kit does not know is the block's `error`
(`BLOCK_FIELD_KIND_UNKNOWN`). Existing fields read as before. No engine renders these kinds yet.

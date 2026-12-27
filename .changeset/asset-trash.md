---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake asset trash <name>` puts a picture of the media catalog in the trash, `foliwake asset restore <name>` takes it out,
and `foliwake asset ls --trash` lists what is there. The server refuses while a page of the live site or the preview shows
the picture. Nothing is removed, and the names stay taken. Needs a server whose engine has a trash; an older one is named as
such.

Every change of the catalog (`add`, `mv`, `tag`, `trash`, `restore`, `import`) that is refused after a try without an answer
asks what became of the request when the refusal does not settle it, and reports it as unknown until something does.

`asset add`, `push --images`, `drafts` and `import` say when a name belongs to a picture in the trash, `asset show` and
`usage` when the picture itself is there. `asset usage --json` has the `state` of the item.

The core contract follows the engine: `media.trash`, `media.restore`, `state` and `trashed` of an item, `trashed` of
`media.list`, and the outcome `trashed` of `media.createPlan`.

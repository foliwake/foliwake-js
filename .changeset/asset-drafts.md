---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake asset drafts` lists the draft pictures of a project (`.foliwake/drafts/signs/left-arm.png` is a draft of
`asset:signs/left-arm`) beside the site's media catalog: new, different, matches version N, not verified or invalid, each
with the command that sends it. It sends and removes nothing, and exits 1 while a draft is not in the catalog.

`foliwake preview` and `foliwake publish` of a linked folder stop when a page they send names such a draft, because the
site would go on showing the old picture; `--ignore-drafts` goes on. Projects without drafts see no change. Draft pictures
are not sent with the code and do not count as uncommitted code; a last commit that holds them is refused.

The core contract follows the engine: `media.resolve`, `media.createPlan`, `media.tags` and `media.tree`, and pictures of
the media catalog in the storage graph.

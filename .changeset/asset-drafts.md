---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

`foliwake asset drafts` compares the draft pictures of a project (`.foliwake/drafts/signs/left-arm.png` is a draft of
`asset:signs/left-arm`) with the site's media catalog: new, different, matches version N, not verified or invalid. A new,
different or not verified draft has the command that sends it. The command sends and removes nothing, and exits 1 unless
every draft matches.

`foliwake preview` and `foliwake publish` of a linked folder say in one line on stderr how many drafts are not in the
catalog as they are here. They go on as before, and say nothing in a project without drafts.

The core contract follows the engine: `media.resolve`, `media.createPlan`, `media.tags` and `media.tree`, and pictures of
the media catalog in the storage graph.

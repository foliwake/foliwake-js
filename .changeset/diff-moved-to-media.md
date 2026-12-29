---
'@foliwake/cli': patch
---

`foliwake release diff` says when a data file of a page moved into Media with the same content, and no longer warns that
it is lost. `--json` has these files as `movedToMedia`, and `detail.warnings` has no `PAGE_LOST_FILES` for a page whose
files only moved. A file with other content, or one that Media does not tell, is called lost as before.

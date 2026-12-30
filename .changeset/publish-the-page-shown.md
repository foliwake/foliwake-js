---
'@foliwake/cli': minor
---

`foliwake release diff --page <page>` printed a command that published every changed page. It now prints one for that
page alone. For this `foliwake publish` has `--page <id or address>`, which may be given several times and also names a
page that has no file in the folder. The commands that `foliwake publish` advises after a refusal, or when new code
waits in the preview, name the files and pages that were chosen as well.

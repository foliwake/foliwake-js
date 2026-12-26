---
'@foliwake/cli': patch
---

`foliwake asset add` with `--alt`, `--title` or `--tag` for a picture that is in the media catalog already changed nothing
and did not say so. It now names what it did not change and prints the command that does (`--update`); `--json` has the
names in `notSet`.

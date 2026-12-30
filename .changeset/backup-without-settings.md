---
'@foliwake/cli': minor
---

`foliwake docker backup` exits 1 when it could save only the data, because the image is older or the settings are not on
this computer. The backup is written as before, and the command says that the settings are not in it. A nightly job now
notices. The backup that `docker update` makes by itself goes on as before.

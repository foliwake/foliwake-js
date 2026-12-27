---
'@foliwake/cli': minor
---

`foliwake asset usage <name>` tells which pages use a picture of the media catalog: live, in the preview and, with the
Foliwake engine on this computer, in the working files of the project, with file and line. It says what it could not
look at.

`foliwake asset add --update` and `asset push --images --update` name the pages before they replace a picture that more
than one page uses. They ask in a terminal; without one they refuse unless `--all-pages` is given. Scripts that replace
shared pictures need the new flag.

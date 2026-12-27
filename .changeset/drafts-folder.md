---
'@foliwake/cli': minor
---

A project can keep its draft pictures in a folder of its choice: `"draftPicturesDir": "../content/.foliwake/drafts"` of a
site in `foliwake.config.json`. `foliwake asset drafts` and the reminders of `preview` and `publish` look there, and
name pictures that are left in `.foliwake/drafts`. This needs a Foliwake engine on this computer that knows the setting;
without one the commands say so.

`foliwake asset drafts` and `foliwake asset add` take `--config`. `asset add` takes a picture outside the current folder
when it is in the drafts folder of the project; any other file there is refused as before.

`foliwake connect` and `foliwake site create` leave the setting out: it is of the computer.

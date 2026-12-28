---
'@foliwake/cli': minor
---

`foliwake asset review`: look at draft pictures in your browser and choose which are sent.

- A page on this computer shows every draft that `foliwake asset send` would list, large and beside the version it
  replaces, with the pages that use it. Keys choose, leave out, undo and lead on to the next undecided one. New pictures
  get their title, alt text and tags there.
- The page writes the same list as `asset send --save` and shows the command that sends exactly this list. It sends
  nothing itself.
- A draft can be chosen only after both sides were on the screen. When its file, the replaced version or the pages
  change meanwhile, also right before the list is written, the decision is gone.
- The page is on `127.0.0.1` only, opens with an address that works once, and asks nobody but the command.
- The list of `asset send --save` is now created readable by its owner only.

---
'@foliwake/cli': minor
---

`foliwake preview` sends indexed files (`.fwix`), and leaves nothing out without a word.

- The kinds of data files a preview sends now come from the engine's own registry. Indexed files were missing, so a
  page that links one could not be previewed or published from a project folder.
- Every file of `content/` that a preview does not send (another type, a symbolic link) is named. When the server has
  kinds of data files that this version does not know, the preview names those kinds.
- `preview --json` has the new fields `notSent`, `unknownKinds` and `problems`. `preview`, `publish` and
  `project unpublish` now print problems on stderr with `--json` too.
- When the server does not accept the pages or cannot build the preview, `preview` prints each problem with its page,
  line and fix; `--verbose` adds the attempt and the engine's own text. Before, it said only that "its result says why".
- A refused `publish` prints the problems of the pages too.

---
'@foliwake/cli': minor
---

`foliwake preview` sends indexed files (`.fwix`), and leaves nothing out without a word.

- The kinds of data files a preview sends now come from the engine's own registry. Indexed files were missing, so a
  page that links one could not be previewed or published from a project folder.
- Files of `content/` that a preview does not send (other types, symbolic links) are named. When the server has a kind
  of data file that this version does not know, the preview says to update the CLI.
- When the server does not accept the pages, `preview` prints each problem with its page, line and fix; `--verbose` adds
  the attempt and the engine's own text. Before, it said only that "its result says why".
- A refused `publish` prints the problems of the pages too.

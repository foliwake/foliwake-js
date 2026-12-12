---
"create-foliwake": patch
---

The sample page (`content/index.md`, both templates) no longer tells you to run `foliwake blocks new callout`:
the `foliwake` npm CLI has no `blocks` command, so the step failed with "command blocks:new:callout not found".
It now says to copy `components/note/` to `components/callout/`, rename its files and change `note` to `callout`
inside them. The site README says that `foliwake blocks new` belongs to the engine's own CLI (an engine checkout).

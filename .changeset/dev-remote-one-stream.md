---
'@foliwake/cli': patch
---

`foliwake dev --remote --watch` can be open in many browser tabs. Each tab kept a connection of its own for the reload,
and a browser opens only about six to one address, so a further tab loaded nothing. All tabs share one now.

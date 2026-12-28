---
'@foliwake/cli': patch
---

`foliwake dev --remote --watch` can be open in many browser tabs. Each tab kept a connection of its own for the reload,
and a browser opens only about six to one address, so a further tab loaded nothing. The tabs share one now; in a browser
without shared workers each keeps its own, with that limit. A page opened just as the server restarts reloads too.

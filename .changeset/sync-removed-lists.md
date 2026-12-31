---
'@foliwake/cli': patch
---

`source sync` printed "0 page(s)" when a retry got an old sync whose long lists the server had removed
(`operation gc`). It now takes the number from the counts that the server keeps, and says since when the lists are
gone.

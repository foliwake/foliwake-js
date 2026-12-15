---
'@foliwake/client': minor
---

New entry `@foliwake/client/indexed-file`: reads records of a Foliwake indexed file (`.fwix`) in the browser with HTTP
range requests. `openIndexedFile(url)` opens a file with one 64 KiB request; `get`, the pages of `scan` and `prefix`,
the iterations `scanEach` and `prefixEach`, and `prefetch` read only the blocks they need, with cursors, read budgets,
a bounded cache and cancellation. A file that changes behind its address is refused when its size or its
strong `ETag` shows it; otherwise use an address that never changes its file. `dataLinks(block)` lists the data files a
block links.

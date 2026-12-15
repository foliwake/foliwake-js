---
'@foliwake/client': minor
---

New entry `@foliwake/client/indexed-file`: reads records of a Foliwake indexed file (`.fwix`) in the browser with HTTP
range requests. `openIndexedFile(url)` opens a file with one 64 KiB request; `get`, `scan`, `prefix` and `prefetch`
read only the blocks they need, with pages, cursors, read budgets, a bounded cache and cancellation. `dataLinks(block)`
lists the data files a block links.

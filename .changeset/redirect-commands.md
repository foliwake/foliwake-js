---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

Check a redirect table, list release rules and test old addresses with `foliwake redirects`. A file of addresses
can become a CSV of missing paths to fill in. Use `--redirects` to preview the server copy, publish it alone or
with pages, or take pages off live with their replacements. Publication shows the changes and asks before leaving
rows out. Rollback now shows changes to the table even when every page and the code stay the same.

Project uploads keep redirect CSVs inline. The core contract includes paged comparisons, batch tests and the
publication review. The CLI refuses to forward RPC requests through HTTP redirects.

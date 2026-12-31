---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

Check a redirect table, list release rules and test old addresses with `foliwake redirects`. A file of addresses
can become a CSV of missing paths to fill in. Use `--redirects` to preview the server copy, publish it alone or
with pages, or review redirects when taking pages off live. Check the review for a replacement at the page's own
address. Older servers can leave that row out until you unpublish the page, delete its file and preview again.
Publication shows the changes and asks before leaving rows out. On servers that compare redirects, rollback
shows changes to the table even when every page and the code stay the same.

Project uploads keep redirect CSVs inline. The core contract includes paged comparisons, batch tests and the
publication review. The CLI refuses to forward RPC requests through HTTP redirects.

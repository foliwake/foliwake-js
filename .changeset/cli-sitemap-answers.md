---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

The command line shows what the server reports of a site's sitemap. After `publish`, `unpublish`, a code release, a
rollback and `migration commit`: `Sitemap /sitemap.xml: 12 addresses.`, or `No sitemap:` and the reason. After
`preview` and `migration prepare` also what would come and go against live. `operation recover` has the line under
each change that it settled. `site status` has a row `Sitemap` for live, with the reason when there is none, and a row
`Note` for each note of the server. Nothing is shown when the server reports nothing: the site code asks for no
sitemap, or the server is from before the sitemap of `site.yaml` (31 December 2026).

`@foliwake/core-contract` is the contract of that engine: `sitemap` in the results of operations, `live.sitemap` and
`notes` in `sites.status`.

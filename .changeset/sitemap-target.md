---
'@foliwake/site-check': minor
---

**BREAKING** for code that builds a `QueryConfig` itself: `sitemap` now has the required field `target`. Add
`target: '/sitemap.xml'` to keep the address you had.

`query.yaml`: `sitemap.target`, the path the sitemap is served at (such as `/news/sitemap.xml`), is accepted and checked
by the engine's rules. Before, the check refused it as an unknown key, although the engine takes it. `parseQueryConfig`
returns it as `sitemap.target`, `/sitemap.xml` when the file names none.

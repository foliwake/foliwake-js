---
'@foliwake/site-check': patch
---

`query.yaml`: `sitemap.target`, the path the sitemap is served at (such as `/news/sitemap.xml`), is accepted and checked
by the engine's rules. Before, the check refused it as an unknown key, although the engine takes it. `parseQueryConfig`
returns it as `sitemap.target`, `/sitemap.xml` when the file names none.

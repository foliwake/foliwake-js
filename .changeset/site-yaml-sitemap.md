---
'@foliwake/site-check': minor
---

`site.yaml`: `sitemap: true` and `sitemap: { target: /<path>.xml }` are accepted and checked by the engine's rules.
Before, the check refused `sitemap` as an unknown key. `parseSiteConfig` returns the target as `sitemap`; the field is
absent when the file does not have the key.

**BREAKING** `query.yaml`: `sitemap` is refused (`QUERY_CONFIG_INVALID`) with the text of the engine, which says what
to write in `site.yaml` instead. `parseQueryConfig` returns no `sitemap` any more, and `QueryConfig` has no such field.

This follows the engine from 31 December 2026 on, where the sitemap is a setting of the site code. Update every server
that publishes the site first: an older engine knows only the line in `query.yaml` and refuses `sitemap` in `site.yaml`.
For a site that stays on an older server, keep `@foliwake/site-check@0.31.0`.

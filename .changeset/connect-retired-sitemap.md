---
'@foliwake/cli': minor
---

**BREAKING** `connect --create` and `site create` no longer send the setting `sitemap` of the site's entry in
`foliwake.config.json` to a new site, whatever it holds, and say so. It is not a setting of a site any more: a site
asks for its sitemap with `sitemap: true` in `site.yaml` of its code. A typing error inside it no longer stops the
command. A server from before 31 December 2026 still reads the setting: a new site there gets none from this
command.

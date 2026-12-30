---
'@foliwake/site-check': minor
---

`site.yaml`: `redirects.from`, the tables of old and new addresses, is accepted and checked by the engine's rules.
Before, the check refused `redirects` as an unknown key, although the engine takes it. `parseSiteConfig` returns the
tables as `redirects`; the field is absent when the file does not have the key.

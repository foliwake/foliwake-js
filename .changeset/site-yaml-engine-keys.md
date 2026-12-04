---
'@foliwake/site-check': patch
---

`site.yaml` accepts every key the engine accepts: `delivery` (`assetPrefix`, `csp`), `links.external`,
`head.fields` and `chrome` (`header`, `footer`), besides `version`, `authoring` and `blocks`, with the engine's
limits and rules. A site whose `site.yaml` names its header and footer pages no longer fails with
`SITE_CONFIG_INVALID: unknown key "chrome"`. `parseSiteConfig` returns the new settings (`delivery`,
`externalLinks`, `headFields`, `chrome`) and `DEFAULT_SITE_CONFIG`. `/editor` is a reserved prefix, as in the engine.

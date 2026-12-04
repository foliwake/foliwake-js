---
'@foliwake/site-check': patch
---

`site.yaml` accepts the engine's head settings next to `head.fields`: `icon` (an `.svg` or `.png` file of the site
code), `appleTouchIcon` (`.png`), `themeColor` (a hex colour, or `light` / `dark` colours), `siteName` and `image`
(`.png`, `.jpg`, `.jpeg`), with the engine's rules. A named file the site code does not have is
`SITE_CONFIG_INVALID`, as the engine refuses such a code release. `parseSiteConfig` returns them as `head`.

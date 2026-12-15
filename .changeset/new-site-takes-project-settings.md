---
'@foliwake/cli': minor
---

`foliwake connect --create` and `foliwake site create` no longer ignore `foliwake.config.json`.

- The new site takes the settings that say how `content/` is read: `mappings`, `owns` and `displayName` of its source,
  and `media`, `sitemap`, `codeRelease` and `files` of the site. The output names what it took.
- What a new site cannot take (other sources, unknown settings) stops the command before anything is created, with a
  list. The new flag `--skip-settings` creates the site without them.
- When the server refuses the settings, the command exits 1 and prints the `foliwake site set` commands that set them.
- `foliwake preview` of a site that was created without code names the missing first release before it sends anything.
  Before, it ended with `SITE_NOT_ADOPTED`, which names another cause.

---
'@foliwake/cli': minor
---

`foliwake publish` of a preview with new site code now makes the code and the pages live as **one release**, so one
`foliwake release rollback` takes back both. Before, the code went live first and the pages in a second release: one
rollback took back only the pages, and the live site showed the old pages on the new code in between.

- Nothing goes live until the whole release is ready: when the preparation or the release is refused, live stays as it
  was. A role that may not release code is told before anything changes.
- With paths, new pages that you did not choose stay off live. New code takes every live page as the preview has it, so
  the publication is refused, with the names, when a live page you did not choose has edits too.
- `publish` never takes a preview that nobody reviewed: when a refused release had already replaced the reviewed
  preview, and after a release with new code, the next `publish` needs a new `foliwake preview`.
- When the server's answer does not arrive, the outcome is reported as unknown, and nothing is sent again. This holds
  for publications of pages and for `project unpublish` too.
- **BREAKING** for scripts that read `--json`: a publication with new code answers `operation: null`, and `pages` is
  empty when nothing went live. New fields: `outcome` (`published`, `nothing`, `refused`, `unknown`), `siteRelease` and
  `messages`. `project unpublish --json` answers the same fields, with the outcome `unpublished`.
- Where new code already waits in the preview (`migration prepare`), `publish --with-code` releases it with the pages;
  without the flag only the pages go live, as before.
- The hint after `foliwake preview` names the publish commands that work in the linked folder.

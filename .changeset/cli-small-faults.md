---
'@foliwake/cli': patch
---

Small faults of the command line, each found by using it.

- One meaning has one exit code, with `--json` as without it. A refusal of a complete command line exits 1; exit 2 is
  for a command line that lacks a flag, a value or the yes. `release rollback <sr> --expect <sr>` for a release that
  is not live exited 2 as text and 1 with `--json`; it exits 1 and names both releases. `page unpreview` without a
  preview, `page unpublish --redirects` without one, and a site without a live release exit 1 too, where the text said
  2. A missing flag or value, and broken `--input`, keep exit 2, now also with `--json`, where it was 1.
- `release rollback`, `code rollback`, `page unpublish` and `page unpreview` ask the server for your role before they
  read anything else about the site. A sign-in or key that may not do it gets `ROLE_FORBIDS`, whatever release or page
  the command line names. Before, `release rollback` answered `ROLLBACK_TARGET_UNKNOWN` for a made-up release and
  `ROLE_FORBIDS` for a real one.
- The first release of a site with redirects took no redirects: `publish --with-code` ended with "The new redirects
  were not taken as they are: the server does not say why". A server reads the tables of a source as its live code
  names them, so the snapshot of the first push had no table. `preview` now has the server read the source again for
  new site code that names tables of `content/` (redirect tables and tables of collections), and builds the preview
  again when that selected another snapshot. The preview says that it shows no redirects of code that is not live.
  When a release does not take a table, the command says where and what to do, from the examples of the server.
- `preview --json` has `sitemap`, which the text printed; `publish --json` with new code has it too.
- `publish --redirects` with nothing to change is `nothing` and exit 0, also without a terminal and `--yes`. It said
  "Nobody can be asked here" and exited 2.
- `site status`: the row `Last` of an operation with more than five pages has their number and the first five.
- The help of `page unpublish --redirects` no longer says that the table can go alone: the command always names pages.
- The lines about pages that `languages` leaves out end with which pages were counted, when that may be the changed
  pages only. A rollback counts among the pages it changes, a publication with new code among all: both are right.

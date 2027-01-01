---
'@foliwake/cli': patch
---

- Exit codes agree with and without `--json`. A refusal of a complete command normally exits 1. A missing flag,
  value or required confirmation, or invalid JSON in `--input`, gives exit 2. `foliwake docker …` still exits 2
  for refusals and 1 when Docker fails. `--exit-code` uses 2 for findings. `operation recover --allow-live`
  exits 2 on a server too old to honor the list.
- When live differs from `--expect`, `release rollback` exits 1 and names both releases. A missing preview for
  `page unpreview` or `page unpublish --redirects`, or a missing live release with `--latest-live`, also gives
  exit 1. Incomplete rollback `--input` gives exit 2. `servers` now rejects unknown flags. With `--json`,
  command-line parsing errors keep the `error` object but omit the parser configuration and argument list.
- For a named target, `release rollback`, `code rollback`, `page unpublish` and `page unpreview` stop before
  reading it when the server reports that your role forbids the action. If the role lookup fails, the reads
  proceed and the server checks the write. One-step rollback reads the plan first, even with `--yes`.
- If somebody builds a preview while your pages are being sent, `preview` now stops instead of replacing theirs.
  It also stops if the server reports that the first build used a different snapshot of your source.
- `publish --with-code` could miss a redirect table the first time new code named it. For redirect and collection
  tables in `content/`, `preview` now asks the server to read the source again with the new code. This must be
  the next sync attempt on that source after your push. The command rebuilds once if the snapshot changes.
  A gap between attempts, a competing preview or a snapshot mismatch stops it before it saves the release locally.
  If the sync or selection lookup fails, the command warns you to retry. The preview does not show redirects
  declared only by new code. When the server refuses a table without a message, the command uses the first
  available example to show the file, row and suggested fix.
- `preview --json` and `publish --json` with new code include `sitemap` when the server reports it.
- `publish --redirects` with nothing to change is `nothing` and exit 0, also without a terminal and `--yes`. It said
  "Nobody can be asked here" and exited 2.
- `site status`: the row `Last` of an operation with more than five pages has their number and the first five.
- The help of `page unpublish --redirects` no longer says that the table can go alone: the command always names pages.
- The lines about pages that `languages` leaves out end with which pages were counted, when that may be the changed
  pages only. A rollback that keeps the same code counts changed pages. A rollback that changes code and a
  publication with new code count all pages.

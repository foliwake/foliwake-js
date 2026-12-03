---
'@foliwake/cli': minor
'foliwake': minor
---

`foliwake publish` in a linked folder publishes a preview built with new site code together with that code
(foliwake/foliwake#10).

- `foliwake preview` takes the code of the last commit; when that code is not live, it now says so: publishing
  the preview also releases that code, which changes every page of the site. It no longer prints a
  `publish --expect` command that the server would refuse.
- `foliwake publish` then asks one question that names both the code and the pages. Yes: it releases the
  reviewed code, rebuilds the preview from the same source snapshots on that code (no new push) and publishes
  its pages, so live holds exactly the reviewed content and code. No: nothing changes, and it prints the two
  commands to do it by hand.
- New flag `--with-code`: `publish --yes` alone never releases code and refuses such a preview, naming the flag;
  `publish --yes --with-code` does both.
- When a step after the code release fails, it says that the code is live but the pages are not, with the
  command that finishes the publication and the one that rolls the code back.
- A refused publication no longer always says "run preview again": it names the command that works for the
  refusal. "Published 1 page(s) did not succeed" now reads "Publishing 1 page failed".

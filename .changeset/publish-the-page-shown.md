---
'@foliwake/cli': minor
---

`foliwake release diff --page <page>` printed a command that published every changed page. It now prints one for that
page alone. For this `foliwake publish` has `--page <id or address>`, which may be given several times and also names a
page that has no file in the folder. The commands that `foliwake publish` advises after a refusal, or when new code
waits in the preview, name the files and pages that were chosen as well.

When pages are named and none of them is there to publish, `foliwake publish` stops, also with `--with-code`: before, it
released the new code alone. Pages named by ID or address need no `content/` folder.

`foliwake publish` with new code checks that the pictures and data files of the chosen pages are still those of the
reviewed preview, as far as the server tells them, and stops when one was replaced in Media since. It names the pages it
cannot check before it asks. `release diff` and the question name redirects that go live with new code, when the server
tells them.

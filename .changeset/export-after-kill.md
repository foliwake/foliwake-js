---
'@foliwake/cli': patch
---

`foliwake asset export` goes on after it was killed while it wrote its own notes. It used to end with "attempt to write
a readonly database" until the unfinished folder was removed.

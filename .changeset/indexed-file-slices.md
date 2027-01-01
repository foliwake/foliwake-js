---
'@foliwake/client': minor
---

`@foliwake/client/indexed-file` reads the public slices of a large indexed file: fixed parts of 16 KiB that the
browser and every cache on the way may keep, so a repeated lookup needs no request, also after a reload. It needs a
server that offers slices; they are off there by default, and without the offer the reader uses byte ranges as before.
Budgets and `parallel` keep their limits; a page of `scan` or `prefix` reads up to its first record by ranges. A slice
that is refused or damaged is replaced by a range, and the file stays on ranges. New: the option `slices: false`, and
`transport` and `fallback` in `file.stats`.

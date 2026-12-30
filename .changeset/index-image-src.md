---
'@foliwake/site-check': minor
---

`query.yaml`: an index can list `image.src`, the address of a page's picture, and up to 20 properties (10 before). Any
other name with a dot is refused, and the message names what is allowed.
Update the engine of every server that publishes the site before a release uses `image.src`. An older engine refuses
the code release.

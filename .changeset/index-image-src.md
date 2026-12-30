---
'@foliwake/site-check': minor
---

`query.yaml`: an index can list `image.src`, the address of a page's picture, and up to 20 properties (10 before). Any
other name with a dot is refused, and the message names what is allowed.
Update every server that publishes the site first. An older engine refuses a code release with `image.src`, and one with
an index of 11 to 20 properties. With such a release live it can neither publish nor preview the site, so make a release
live that has neither before you go back to an older engine.

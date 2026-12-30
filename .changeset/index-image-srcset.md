---
'@foliwake/site-check': minor
---

`query.yaml`: an index can list `image.srcset`, the sizes of a page's picture as the text of a `srcset` attribute. Any
other name with a dot but `image.src` is still refused, and the message names what is allowed.
Update every server that publishes the site first. An older engine refuses a code release with `image.srcset`. With such
a release live it can neither publish nor preview the site, so make a release live without it before you go back to an
older engine.

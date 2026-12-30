---
'@foliwake/site-check': minor
---

**BREAKING** for code that builds a `SiteConfig` itself: it now has the required field `pageImage`. Add
`pageImage: null` to keep what you had.

`site.yaml`: `pageImage: first` is accepted. A page that names no `image` then has the first picture of its body as its
page image, in link previews and in indexes with `image.src`. Any other value is refused, and the message names what is
allowed. `parseSiteConfig` returns the setting as `pageImage`, `null` when the file does not have it.
Update every server and Worker of the site first: an older engine refuses such a code release, and an older Worker
answers `503` for live pages.

---
'@foliwake/server': minor
---

`@foliwake/server/full-page`: an app server that has checked its own member reads the full version of a page with closed
blocks. `createFullPageReader(config, client, { right, issuer, kid, privateKeyEnv }).read(path)` signs a grant for each
request and returns the full page or throws, and never the public page in its place. The Foliwake server must know
grants and list the public key.

`FoliwakePageError` has `retryable` (whether the same read may succeed a little later), `grantRefusal` and the new kind
`not_full`. A request of the origin client takes `cache: 'no-store'`.

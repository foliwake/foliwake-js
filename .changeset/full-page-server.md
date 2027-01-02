---
'@foliwake/server': minor
---

`@foliwake/server/full-page`: an app server that has checked its own member reads the full version of a page with closed
blocks. `createFullPageReader(config, client, { right, issuer, kid, privateKeyEnv }).read(path)` signs a grant for each
request and returns the full page or throws, and never the public page in its place. An answer that is not the full page
is a `FoliwakeGrantError` with a `reason`. The Foliwake server must know grants and list the public key.

`FoliwakePageError` has `retryable`: whether the same read may succeed a little later. A request of the origin client
takes `cache: 'no-store'`. `readEnvelope` refuses an answer to a grant, which a wrong cache could give to everybody, and
a path longer than the 200 characters that a page can have. Messages about a private key no longer show its `kid`.

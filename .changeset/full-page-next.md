---
'@foliwake/next': minor
---

`@foliwake/next/full-page`: `createFullPageReader({ right, issuer, kid, privateKeyEnv })` gives a reader of the full
version of a page with closed blocks, for a member the app has checked. Pass it as `read` to `<FoliwakeServerPage>`. It
reads for each request and makes the page dynamic; inside a cache function of Next, or in a route with
`dynamic = 'force-static'`, it throws.

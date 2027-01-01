---
'@foliwake/cli': minor
---

`foliwake docker` can let the instance's Varnish keep slices of large indexed files, in memory of their own. It is off
by default.

- `foliwake docker configure --cache-slices 256M` gives Varnish that memory; Varnish starts again with an empty cache.
- `foliwake docker configure --offer-slices` then tells readers that slices exist, once Varnish was seen to keep them
  apart from pages. Otherwise the offer stays off. An update to another image and every `configure` see to that again.
- `--cache-slices none` takes both back in one step; `--no-offer-slices` takes back the offer alone.
- `foliwake docker status` has a line `Slices`: what is set, and whether Varnish keeps them apart now.
- `FOLIWAKE_SLICES` in your own lines of `.env` goes on working. The two flags need that line gone.
- With slices on, earlier versions of this package refuse the instance's settings. Switch slices off before going back
  to one.

---
'@foliwake/cli': minor
---

`foliwake docker` can let the instance's Varnish keep slices of large indexed files, in memory of their own. It is off
by default.

- `foliwake docker configure --cache-slices 256M` gives Varnish that memory; Varnish starts again with an empty cache.
- `foliwake docker configure --offer-slices` then tells readers that slices exist. It is refused until Varnish keeps
  them apart from pages.
- `--cache-slices none` takes both back in one step; `--no-offer-slices` takes back the offer alone.
- `foliwake docker status` shows a line `Slices` while the instance has that memory.
- With slices on, earlier versions of this package refuse the instance's settings. Switch slices off before going back
  to one.

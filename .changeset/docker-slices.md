---
'@foliwake/cli': minor
---

`foliwake docker` can let the instance's Varnish keep slices of large indexed files, in memory of their own. It is off
by default.

- `foliwake docker configure --cache-slices 256M` gives Varnish that memory; Varnish starts again with an empty cache.
- `foliwake docker configure --offer-slices` then tells readers that slices exist. It is refused until Varnish was seen
  to have that memory.
- `--cache-slices none` takes both back in one step; `--no-offer-slices` takes back the offer alone.
- `foliwake docker status` has a line `Slices`: what is set, and whether Varnish has memory for them now.
- `FOLIWAKE_SLICES` in your own lines of `.env` goes on working. These flags change nothing until that line is gone.
- With slices on, earlier versions of this package refuse the instance's settings. Switch slices off before going back
  to one.

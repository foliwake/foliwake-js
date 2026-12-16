---
'@foliwake/cli': minor
---

`foliwake docker` can let the instance's Varnish keep slices of large indexed files. It is off by default. An instance
that does not use it gets the same `compose.yaml` and `.env` as before, apart from the version of this package that
every release writes there, and needs no more memory.

- `foliwake docker configure --cache-slices 256M` gives Varnish a second storage, for slices alone. The command asks
  Varnish whether its rules keep them apart from pages, and says what is wrong if not. An engine image that does not
  know slices is refused before anything changes. Varnish starts again with an empty cache.
- `foliwake docker configure --offer-slices` then tells readers that slices exist. It is refused until Varnish keeps
  them apart, and together with any other change.
- `--cache-slices none`, `--no-offer-slices` and `--cache none` switch off in one step. `foliwake docker update` to an
  older image does it by itself and says how to switch on again.
- `foliwake docker status` shows the sizes of both storages and the state of the offer.
- `foliwake docker update` changes nothing of the instance until the pull and the backup have succeeded: not its files,
  and not which image a name such as `:main` stands for on this computer. Before, a backup that failed left the new
  image in the settings.
- Once `--cache-slices` or `--offer-slices` is used, earlier versions of this package refuse the instance's settings.
  Switch slices off before going back to one.

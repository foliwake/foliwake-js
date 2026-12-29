---
'@foliwake/cli': minor
---

`foliwake docker backup` saves a whole instance: the data, its settings (`.env` and `compose.yaml`), which image ran, and
files that `--include` names. The server keeps running. `foliwake docker restore --from <archive>` brings the instance
back from that one file, on a new computer too, and leaves it stopped; `foliwake docker start` then makes its containers
from the restored settings. Into an instance that exists it restores the data, and with `--settings` also the settings;
`--image` names another image to restore with. The new `foliwake docker compare` compares each site with its bucket and
changes nothing. All of this needs a Foliwake image that knows such archives. With an older one `backup` saves the data
alone, as before, and says so. Older archives can still be restored.

`foliwake docker update` makes this backup before it writes the new settings, so the archive has the settings and the
image that ran.

The commands that change an instance exclude each other on one computer: a second one is refused at once and says which
one runs.

`foliwake docker remove` no longer deletes the backups in the settings folder of the instance. `docker restore` without a
name takes the instance that a new archive is of, and `--settings` needs `--yes` without a terminal, as `--replace` does.

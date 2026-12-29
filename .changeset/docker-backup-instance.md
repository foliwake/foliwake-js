---
'@foliwake/cli': minor
---

`foliwake docker backup` saves a whole instance: the data, its settings (`.env` and `compose.yaml`), which image ran,
and files that `--include` names. The server keeps running. `foliwake docker restore --from <archive>` brings the
instance back from that one file, on a new computer too, and leaves it stopped, on the exact image that ran; `foliwake
docker start` then makes its containers from the restored settings. Into an instance that exists it restores the data
and leaves the settings. `--image` names another image to restore with. The new `foliwake docker compare` compares
each site with its bucket and changes nothing. All of this needs a Foliwake image that knows such archives. With an
older one `backup` saves the data alone, as before, and says so. Older archives can still be restored.

`docker restore --replace` needs an image that checks the whole archive before it touches the present data. With an
older one it is refused; `--image` names a newer one. Without a name `docker restore` takes the instance that a new
archive is of.

`foliwake docker update` makes this backup before it writes the new settings, so the archive has the settings and the
image that ran. An update that was stopped after Docker had switched the container is settled by the next one, before
it begins: finished, with the refresh of the caches and the command that rolls back, or taken back when the image
before is asked for. `docker start` and `docker restart` refuse while the servers of both images are there.

The commands that change or start an instance exclude each other on one computer: a second one is refused at once and
says which one runs.

`foliwake docker remove` no longer deletes the backups in the settings folder of the instance. A helper container that
could not be removed is named, with the command that removes it.

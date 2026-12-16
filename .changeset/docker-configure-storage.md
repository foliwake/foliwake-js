---
'@foliwake/cli': minor
---

`foliwake docker configure` can set the S3 storage of an instance: `--storage-endpoint`, `--storage-region`,
`--storage-bucket` and `--storage-create-buckets`. They hold for sites created afterwards. The key is read from the
environment of the command, kept when the instance has one, or asked hidden; never from a flag.

`install` and `configure` now refuse an S3 address, a region or a bucket name that the server would refuse at its start,
before anything is written: a bucket name must hold `{site}`, and an address holds no user, password or path. The
messages and `docker status` never repeat a password that was typed into an address.

When `FOLIWAKE_STORAGE_*` lines were written into an instance's `.env` by hand, the commands still refuse the file, but
the message now says how to move them into the settings.

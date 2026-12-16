---
'@foliwake/cli': minor
---

`foliwake docker configure` can set the S3 storage of an instance: `--storage-endpoint`, `--storage-region`,
`--storage-bucket` and `--storage-create-buckets`. They hold for sites created afterwards. The key is read from the
environment of the command, kept when the instance has one, or asked hidden; never from a flag.

When `FOLIWAKE_STORAGE_*` lines were written into an instance's `.env` by hand, the commands still refuse the file, but
the message now says how to move them into the settings.

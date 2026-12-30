---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

Encrypted copies of a Docker instance in a bucket of their own. `foliwake docker backup-setup` asks for the bucket, its
key and public keys of `age`, tries them, and keeps them in a private `backup.env`. `foliwake docker backup --to-remote`
makes the archive of the whole instance, encrypts it, uploads it and reads it back; its exit code is 0 only when the new
copy is good and recorded, and `--keep-local <n>` then deletes older archives of this command whose copy was verified.
`foliwake docker backup-status` tells the age of the last good copy and exits 1 when there is none or it is older than
30 hours; `docker status` has a line about it. `foliwake docker backup-timer` prints a systemd timer and a cron line for
every night. `foliwake docker restore --from-remote backup.env --identity <key>` brings the instance back on a new
computer that has nothing but these two files. On Windows this works in WSL. All of this needs a Foliwake image whose
engine knows encrypted copies.

`foliwake docker remove` also leaves `backup.env` in the settings folder, and names it.

The commands clean up after themselves when the terminal or the SSH connection is lost (SIGHUP), as after Ctrl-C.

`@foliwake/core-contract` is that of the engine's main: `redirects.check` and `redirects.test`, the optional
`liveWrites` of `operations.recover`, and the optional `abandoned` of an operation.

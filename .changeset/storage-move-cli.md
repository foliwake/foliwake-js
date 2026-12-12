---
"@foliwake/core-contract": minor
"@foliwake/cli": minor
---

Move a site's storage from the command line. `@foliwake/core-contract` now describes the engine's storage
procedures (`sites.storageSummary`, `checkStorage`, `checkStorageTarget`, `moveStoragePlan`, `moveStorage`,
`storageMove`, `stopStorageMove`, `resumeStorageMove`, `cancelStorageMove`, `removePreviousStoragePlan`,
`removePreviousStorage`) and their `STORAGE_*` error codes. `@foliwake/cli` adds four commands:

- `foliwake site storage`: where the site's releases are kept, usage, the last check, a storage move and the old
  copy a move kept; `--check` checks the storage now, `--wait` follows an unfinished move.
- `foliwake site move-storage --to local|r2|s3|other …`: checks the new storage, prints the plan, asks for the
  site id (`--confirm <site-id>` or `--yes` without a terminal), moves and follows the move with its progress.
  `--pause-publishing` makes publishing wait for the whole move (off by default: publishing goes on during the
  copy). `--back` moves back to the old copy, `--resume` and `--stop` act on the site's move, `--check-only` and
  `--dry-run` change nothing.
- `foliwake site cancel-move-storage`: cancels a stopped or failed move before its switch.
- `foliwake site remove-old-storage`: deletes the old copy after its plan and the typed site id.

Keys are named by their environment variables on the server (`--access-key-env`, `--secret-key-env`); their
values never pass through the CLI. These commands need a server with the storage move; an older one answers
`PROCEDURE_UNKNOWN` and the command says the server must be updated.

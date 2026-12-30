---
'@foliwake/cli': minor
---

`foliwake asset add`, with and without `--update`, and `asset push --images` ask the server for the bytes of a file also
when its item shows that file already. When the storage has lost them, the file is sent again and the command says that
it is stored again (`storedAgain` with `--json`). The item does not change. Before, nothing was sent.
When the server does not say that it has the file, because it refuses it or cannot check it, the command says so and
exits 1.

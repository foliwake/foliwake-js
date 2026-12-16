---
'@foliwake/indexed-file': minor
'@foliwake/cli': minor
'foliwake': minor
---

Indexed files (`.fwix`) can be made without Docker, a server or the engine's source.

- `foliwake index build` makes one from CSV or JSONL, and `foliwake index verify` checks one. They are the engine's own
  commands: the same options, the same output, the same bytes. After a refusal they also say how rows are counted and
  what to do.
- New package `@foliwake/indexed-file`: the writer and the whole check for Node.js scripts, for files of any size.
- `foliwake asset add` checks an indexed file on this computer before it sends it, so a damaged one is refused at once.
  A file over 64 MiB that the server has already is not checked again.

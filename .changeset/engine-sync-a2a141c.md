---
"@foliwake/core-contract": minor
"@foliwake/site-check": patch
"@foliwake/client": patch
---

Copies from the engine updated to foliwake/foliwake a2a141ca.

- `@foliwake/core-contract` gains every API the engine added since the last copy: the storage-management procedures
  and their operation kinds, the Pages answers' `dataUpdated` filter and `dataKnown` / `dataUpdated` fields
  (structured content), the code-deploy gate `data` (an automatic release is held when a migration read collection
  data again) and the new error codes.
- `@foliwake/site-check`: the structured-content checks gain file fields, refs shown in a display and picture kinds.
- `@foliwake/client`: the indexed-file reader records its new source commit; its files are unchanged.

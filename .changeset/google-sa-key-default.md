---
"@foliwake/cli": patch
---

`foliwake source add` for Google Drive and Google Docs now names the service-account key `GOOGLE_SA_KEY` by
default (before: `FOLIWAKE_GOOGLE_SA_KEY`). The engine reserves every `FOLIWAKE_` name for its own settings and
refuses a source that names one (foliwake/foliwake#87), so the old default no longer loads on an updated server.
Pass `--key <NAME>` to use another name. The `credential set` and `credential rm` examples use the new name.
To move sources that name `FOLIWAKE_GOOGLE_SA_KEY` before the server update: `foliwake credential set
GOOGLE_SA_KEY --from-file key.json`, point the sources at it, then `foliwake credential rm FOLIWAKE_GOOGLE_SA_KEY`.

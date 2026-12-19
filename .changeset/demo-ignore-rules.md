---
"create-foliwake": patch
---

`--template <demo>` takes a demo whose `foliwake.config.json` has an ignore rule, `{ "match": "showroom.md",
"ignore": true }`, when the demo's `template.json` leaves that file out. The new project does not get the rule, since
it does not get the file. An ignore rule for a file that is kept, a pattern, or any other key is still refused.

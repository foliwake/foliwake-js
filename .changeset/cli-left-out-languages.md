---
'@foliwake/cli': minor
'@foliwake/core-contract': minor
---

The command line prints the pages that `languages` of the site code leaves out of the links between languages, after
`preview`, `publish` (also with new code), `code release`, `code rollback` and `release rollback`: one line for each
folder or ending and reason, such as ``1 page in /de (/de/odd): no `lang`; write `lang: de`.``, then how many pages are
not listed, and once what to write. Nothing is printed when the server reports no such page; a server from before 1
January 2027 reports none.

`preview --json` and `publish --json` with new code have the report in the new field `leftOutLanguages`, when the
server sends one. `@foliwake/core-contract` is the contract of that engine, with `leftOutLanguages` in the results of
operations.

---
'@foliwake/cli': minor
'foliwake': minor
---

`foliwake index build data/airports.csv --key code --out content/data/airports.fwix` makes an indexed file from one CSV
table, without a dataset document. `--key` names the column to look rows up by. Every value is text. The command says
which columns become public before it begins, `--columns` limits them, and it stops at a column whose name looks personal
until you name it yourself.

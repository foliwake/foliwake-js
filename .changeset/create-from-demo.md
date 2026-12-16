---
'create-foliwake': minor
'@foliwake/cli': minor
'foliwake': minor
---

Start from a demo with one command: `npx foliwake create my-australia --template australia`, or
`npm create foliwake@latest my-australia -- --template australia`. `--template` takes the name of a demo of the
Foliwake showroom besides `minimal` and `examples`. The demo is downloaded from GitHub with Node alone, checked, named
after your folder and committed as the first commit. The built-in templates still need no network. In the API of
`create-foliwake`, `template` of a request is now any string, and a result has `demo`.

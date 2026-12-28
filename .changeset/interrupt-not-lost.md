---
'@foliwake/cli': patch
---

One Ctrl-C always stops a command. It was lost when it came just as a progress line or a sign-in ended (`asset import`,
`asset send`, `create`, `connect`), and the command went on until a second one.

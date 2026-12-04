---
'@foliwake/cli': minor
'foliwake': minor
---

Signing in works without a system keychain, as `foliwake create` should on a server or in a container. `login`,
`create` and `connect` keep the token in the macOS Keychain, or in the Linux Secret Service only when a probe
item is stored, read back and cleared before the code is shown; otherwise (also on Windows) in the 0600 file
`credentials.json`, with one line that says where. There is no question and no failure any more. A keychain that
refuses the token after the approval gives way to the file; when even the file cannot keep it, the new token is
revoked on the server and the sign-in fails. `--insecure-storage` is on `create` and `connect` too and uses the
file even where a keychain works. After a sign-in that failed, `create` prints the exact command that links the
folder later (`cd <folder> && foliwake connect --create <id> --server <origin>`). The lifetime of a token that
could not be revoked now says 30 days for an account with installation authority.

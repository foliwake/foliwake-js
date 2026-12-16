---
'@foliwake/cli': minor
'foliwake': minor
---

`foliwake asset add`, `push`, `status` and `fetch`: large data files go into the site's store, and small pointer files
(`<file>.ptr`) into your repository. Until now only the engine's own command had them.

- `npx foliwake asset add content/data/stops.fwix` uploads the file in parts, goes on after an interruption, and writes
  the pointer and the `.gitignore` line only after the server has the file.
- `asset push` does this for every data file over 256 KiB of a folder, `asset status` lists what the server has, and
  `asset fetch --beside` brings the files back in another clone.
- The site and the server are named on stderr. A refusal says the next step, for example on a site that has no code
  release yet.
- A large transfer shows its progress in one line: percent, speed and time left, then the check on the server.
  `foliwake preview` shows it too.
- `foliwake preview` waits when the server still checks a large file or is busy checking others.
- A file that the server refuses, or that cannot be read, does not stop the other files of `asset add`, `push` and
  `fetch`: each is named, with the bytes that were sent of it, and the command exits 1.

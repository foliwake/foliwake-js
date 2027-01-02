# foliwake

## 0.35.0

### Patch Changes

- Updated dependencies [6ef5e85]
  - @foliwake/cli@0.35.0

## 0.34.0

### Patch Changes

- Updated dependencies [c3c9c5b]
- Updated dependencies [02c0711]
- Updated dependencies [3cbc874]
  - @foliwake/cli@0.34.0

## 0.33.0

### Patch Changes

- Updated dependencies [4323a51]
  - @foliwake/cli@0.33.0

## 0.32.0

### Patch Changes

- Updated dependencies [7992510]
- Updated dependencies [7992510]
- Updated dependencies [7992510]
- Updated dependencies [2a68ccf]
- Updated dependencies [4df2fe4]
- Updated dependencies [a318c59]
- Updated dependencies [7992510]
  - @foliwake/cli@0.32.0

## 0.31.0

### Patch Changes

- Updated dependencies [bcfb273]
- Updated dependencies [ecc4f60]
- Updated dependencies [a63fca6]
- Updated dependencies [bcfb273]
- Updated dependencies [bcfb273]
- Updated dependencies [bcfb273]
  - @foliwake/cli@0.31.0

## 0.30.0

### Patch Changes

- Updated dependencies [a65c933]
- Updated dependencies [007b1fc]
- Updated dependencies [676ee0d]
  - @foliwake/cli@0.30.0

## 0.29.0

### Patch Changes

- Updated dependencies [8324af5]
- Updated dependencies [2f7570e]
  - @foliwake/cli@0.29.0

## 0.28.0

### Patch Changes

- Updated dependencies [22a6576]
- Updated dependencies [392e089]
  - @foliwake/cli@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [17904c7]
- Updated dependencies [2935608]
- Updated dependencies [412520d]
  - @foliwake/cli@0.27.0

## 0.26.0

### Patch Changes

- Updated dependencies [4bc3360]
- Updated dependencies [e4c09dc]
- Updated dependencies [49ea928]
- Updated dependencies [8992ff5]
  - @foliwake/cli@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [f7df3e7]
  - @foliwake/cli@0.25.0

## 0.24.0

### Patch Changes

- Updated dependencies [bdff69d]
  - @foliwake/cli@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [ccdd78b]
  - @foliwake/cli@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [d2eedcd]
- Updated dependencies [d2eedcd]
  - @foliwake/cli@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [f5f0b56]
- Updated dependencies [9d4c902]
  - @foliwake/cli@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [6565c27]
  - @foliwake/cli@0.20.0

## 0.19.0

### Patch Changes

- @foliwake/cli@0.19.0

## 0.18.0

### Patch Changes

- Updated dependencies [1cf225c]
  - @foliwake/cli@0.18.0

## 0.17.0

### Patch Changes

- e3a0af0: The package pages on npm link to the Foliwake website, https://foliwake.org: each README names it in its first
  lines, and it is the homepage of the `foliwake` package.
- @foliwake/cli@0.17.0

## 0.16.0

### Minor Changes

- 18891af: `foliwake asset add`, `push`, `status` and `fetch`: large data files go into the site's store, and small pointer files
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
- 740208d: Start from a demo with one command: `npx foliwake create my-australia --template australia`, or
  `npm create foliwake@latest my-australia -- --template australia`. `--template` takes the name of a demo of the
  Foliwake showroom besides `minimal` and `examples`. The demo is downloaded from GitHub with Node alone, checked, named
  after your folder and committed as the first commit. The built-in templates still need no network. In the API of
  `create-foliwake`, `template` of a request is now any string, and a result has `demo`.

### Patch Changes

- Updated dependencies [18891af]
- Updated dependencies [740208d]
- Updated dependencies [1d0eebf]
- Updated dependencies [fbbf5f1]
- Updated dependencies [87b67a2]
- Updated dependencies [efd3fbf]
  - @foliwake/cli@0.16.0

## 0.15.0

### Patch Changes

- Updated dependencies [227c7bf]
  - @foliwake/cli@0.15.0

## 0.14.1

### Patch Changes

- Updated dependencies [3f9258b]
  - @foliwake/cli@0.14.1

## 0.14.0

### Patch Changes

- Updated dependencies [b6ee27d]
- Updated dependencies [ca07010]
  - @foliwake/cli@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [13383d1]
- Updated dependencies [6a3d8a2]
  - @foliwake/cli@0.13.0

## 0.12.1

### Patch Changes

- Updated dependencies [835fd54]
  - @foliwake/cli@0.12.1

## 0.12.0

### Minor Changes

- 5c55ff8: Signing in works without a system keychain, as `foliwake create` should on a server or in a container. `login`,
  `create` and `connect` keep the token in the macOS Keychain, or in the Linux Secret Service only when a probe
  item is stored, read back and cleared before the code is shown; otherwise (also on Windows) in the 0600 file
  `credentials.json`, with one line that says where. There is no question and no failure any more. A keychain that
  refuses the token after the approval gives way to the file; when even the file cannot keep it, the new token is
  revoked on the server and the sign-in fails. `--insecure-storage` is on `create` and `connect` too and uses the
  file even where a keychain works. After a sign-in that failed, `create` prints the exact command that links the
  folder later (`cd <folder> && foliwake connect --create <id> --server <origin>`). The lifetime of a token that
  could not be revoked now says 30 days for an account with installation authority.

### Patch Changes

- Updated dependencies [5c55ff8]
  - @foliwake/cli@0.12.0

## 0.11.1

### Patch Changes

- @foliwake/cli@0.11.1

## 0.11.0

### Minor Changes

- 24e4a66: `npx foliwake` is enough for the whole quickstart, with Docker as the only other requirement.
  
  - `foliwake docker install | list | status | start | stop | restart | logs | link | update | backup | restore |
    configure | remove | exec` now ship in the CLI: they drive this computer's own `docker` and `docker compose`
    (Compose 2.24 or later) and need no engine checkout. They are the engine's commands, moved here: the same
    flags, texts, settings folder (`~/.config/foliwake/docker/<name>/`) and labels, so instances installed by
    either are the same.
  - `docker install` no longer asks for the image: it uses `ghcr.io/foliwake/foliwake:main` and names it in the
    «Ready» line; `--image` still pins a tag, digest or local build.
  - `foliwake dev` without `--remote` works without the engine on this computer: it runs the engine's own `dev` in a
    throwaway container of the Foliwake image (the image of the Docker instance the folder is linked to, or of the
    only one; `--image` names another). The folder is mounted at the same path, the port is published on
    127.0.0.1 only, the container runs as you and gets none of your environment. `--watch`, `--watch-polling`,
    `--config`, `--site` and `--content` are passed to it. It needs an image whose engine reads
    `FOLIWAKE_DEV_LISTEN_HOST`.
  - Commands that need the engine now say how to run them in a Foliwake server in Docker:
    `foliwake docker exec -- <command>`.
- c538cc2: `foliwake publish` in a linked folder publishes a preview built with new site code together with that code
  (foliwake/foliwake#10).
  
  - `foliwake preview` takes the code of the last commit; when that code is not live, it now says so: publishing
    the preview also releases that code, which changes every page of the site. It no longer prints a
    `publish --expect` command that the server would refuse.
  - `foliwake publish` then asks one question that names both the code and the pages. Yes: it releases the
    reviewed code, rebuilds the preview from the same source snapshots on that code (no new push) and publishes
    its pages, so live holds exactly the reviewed content and code. No: nothing changes, and it prints the two
    commands to do it by hand.
  - New flag `--with-code`: `publish --yes` alone never releases code and refuses such a preview, naming the flag;
    `publish --yes --with-code` does both.
  - When a step after the code release fails, it says that the code is live but the pages are not, with the
    command that finishes the publication and the one that rolls the code back.
  - A refused publication no longer always says "run preview again": it names the command that works for the
    refusal. "Published 1 page(s) did not succeed" now reads "Publishing 1 page failed".

### Patch Changes

- Updated dependencies [24e4a66]
- Updated dependencies [c538cc2]
  - @foliwake/cli@0.11.0

## 0.10.2

### Patch Changes

- 964b5e5: Links point to the public documentation on foliwake.org (`docs.foliwake.org`, `sdk.foliwake.org`); the config
  schemas' `$id` is under `https://foliwake.org/schemas/`.
- Updated dependencies [964b5e5]
  - @foliwake/cli@0.10.2

## 0.10.1

### Patch Changes

- @foliwake/cli@0.10.1

## 0.10.0

### Patch Changes

- Updated dependencies [886f4b4]
- Updated dependencies [ea82b05]
- Updated dependencies [d53aa34]
  - @foliwake/cli@0.10.0

## 0.9.0

### Patch Changes

- Updated dependencies [c8e7363]
- Updated dependencies [0cfb15c]
- Updated dependencies [69dee17]
  - @foliwake/cli@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [8f83657]
  - @foliwake/cli@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [3195ef3]
  - @foliwake/cli@0.7.0

## 0.6.0

### Minor Changes

- 5144ae1: New package `foliwake`: the short name of `@foliwake/cli` for `npx foliwake`; it runs `@foliwake/cli` of the
  same version and has no code of its own. `@foliwake/cli` exports its command entry as `@foliwake/cli/bin`.

### Patch Changes

- Updated dependencies [a676091]
- Updated dependencies [796eb0d]
- Updated dependencies [243d817]
- Updated dependencies [c8e05ad]
- Updated dependencies [cf9750f]
- Updated dependencies [5144ae1]
  - @foliwake/cli@0.6.0

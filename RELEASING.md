# Releasing

The owner releases; agents never tag or publish.

- Registry: npm (`https://registry.npmjs.org`), public, scope `@foliwake` (npm organisation `foliwake`).
  `publishConfig` is `{ "access": "public", "provenance": true }`; no custom registry.
- Tag format: **`v<version>`** (for example `v0.3.0`): one tag for all packages, which share a version. A
  release candidate `v0.3.0-rc.1` is published under the npm dist-tag `next` (never `latest`); a final version
  under `latest` (`tools/packages-version.mjs --dist-tag`).
- Versions and changelogs: [Changesets](https://github.com/changesets/changesets). Every pull request that
  changes a package adds a changeset (`pnpm changeset`; CONTRIBUTING.md). All packages are one `fixed` group
  (`.changeset/config.json`): they always get the same version.
- Workflows:
  - [`release.yml`](.github/workflows/release.yml), on every push to `main`: while changesets are pending, it
    opens or updates the pull request **"Version packages"** (`changesets/action`): the next shared version in
    every `package.json`, the changesets' entries in every `CHANGELOG.md`. When that pull request is merged
    (no changeset left) and the version is neither tagged nor on npm, it tags the merge commit `v<version>` and
    dispatches `publish.yml` on that tag (its own run: npm trusted publishing checks the workflow that starts a
    run, so `publish.yml` is never called as a reusable workflow).
  - [`publish.yml`](.github/workflows/publish.yml), the one publish path (dispatched on the tag by `release.yml`,
    or run by the push of a tag `v<version>` or a manual dispatch):
    - `pack` (no token, `contents: read`): checks that the versions are one 0.x version equal to the tag
      (`tools/packages-version.mjs`), builds, typechecks, runs the tests, packs the tarballs with `pnpm pack`
      (which rewrites `workspace:*` to the exact version), installs exactly those files into a throwaway
      consumer and uses them, checks their hygiene (`tools/check-package-tarballs.mjs` with
      `tools/package-tarball-hygiene.mjs`: only whitelisted files; no credentials files or secrets, no local
      paths, no internal hosts, no source maps, no private names from `FOLIWAKE_PRIVATE_NAMES`, no references
      to private history), runs `npm publish --dry-run` on each tarball and uploads them with their checksums.
    - `publish` (only for a tag): runs in the GitHub environment `packages-publish` (the owner's approval;
      `contents: read`, `id-token: write` for provenance), refuses a private repository, checks that the tag
      points at the checked commit on `main`, refuses a version that exists, and publishes exactly the checked
      tarballs (checksums) in dependency order with `npm publish --provenance --access public --tag <dist-tag>`
      through npm trusted publishing (OIDC, npm 11.5.1 or newer): there is no npm token. The package list and
      order: `tools/packages.mjs`.
  - Dry run: Actions → "Publish" → Run workflow on `main` with `dry-run` checked (the default); it runs `pack`
    only. Locally: `pnpm check:tarballs`, then `npm publish .tarballs/<tarball> --dry-run`.
- Before a release, check the list of data file kinds against the engine it is for: build a checkout of the engine's
  `main`, then run `node tools/data-kinds-sync.mjs <engine checkout> --check`. Exit 1 means the engine has other kinds:
  run `pnpm data-kinds:sync <engine checkout>` and release that change first. No test here can notice it, because the
  engine is another repository.
- In the same checkout, check the modules that `foliwake asset` shares with the engine:
  `node tools/asset-files-sync.mjs <engine checkout> --check`. Exit 1 names the modules that the engine has changed:
  run `pnpm asset-files:sync <engine checkout>` and release that change first.
- In the same checkout, check the writer of indexed files: `node tools/indexed-writer-sync.mjs <engine checkout>
  --check`. Exit 1 names the files that the engine has changed: run `pnpm indexed-writer:sync` and `pnpm
  indexed-file:sync` with that checkout and release that change first. Otherwise npm and the engine may write different
  bytes for the same data.
- To release: review and merge the "Version packages" pull request (update the compatibility table of `README.md` in it
  when it changes, and run `pnpm packages:reference`), then approve the `publish` job. A pull request opened
  with the workflow token starts no CI run by itself: close and reopen it (or push a commit to it) so the
  required `CI` check runs.
- Release candidates: in a pull request, `pnpm changeset pre enter rc` (writes `.changeset/pre.json`); the
  "Version packages" pull request then gives `0.x.y-rc.N`, published under the npm dist-tag `next`, never
  `latest`. `pnpm changeset pre exit` in a later pull request returns to final versions. Without Changesets, a
  tag `v<version>` pushed by the owner on a `main` commit with that version still publishes it.
- Owner setup (once, before the first publish):
  1. npm: on every package (Settings → Trusted Publisher → GitHub Actions): organisation `foliwake`, repository
     `foliwake-js`, workflow `publish.yml`, environment `packages-publish`, **Allow npm publish** on. A package that
     does not exist yet on npm must be put there first: [A new package](#a-new-package).
  2. GitHub: Settings → Environments → `packages-publish`: required reviewer = the owner, deployment branches
     and tags = selected: tag rule `v*` (publish.yml always runs on the release tag). No
     npm secret. Settings → Rules: a tag ruleset on `v*` that lets only the
     owner and the GitHub Actions app (release.yml tags releases) create such tags and nobody update or delete
     them, and a branch ruleset on `main` (pull requests, the `CI` check required). Settings → Actions →
     General: allow GitHub Actions to create pull requests (the "Version packages" pull request).

## A new package

npm accepts a trusted publisher only for a package that exists
([npm trust](https://docs.npmjs.com/cli/v11/commands/npm-trust)), and one that has published nothing after 2 days
expires ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). So the owner does this once for each new
package, on the day of its first release and **before** the "Version packages" pull request is merged. Otherwise the
`publish` job stops at this package, after it has published the ones before it.

The first version is a placeholder with a number of its own. It must not be the number of the coming release, because
`publish.yml` refuses a version that exists. It has no provenance: npm makes that only in a supported CI
([provenance](https://docs.npmjs.com/generating-provenance-statements)), while our `package.json` files ask for it, so
the command turns it off. For `@foliwake/indexed-file`, in a clean checkout of `main` with Node.js 22.22 or later:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm check:tarballs                     # packs every package and checks and uses the files
mkdir .bootstrap
tar -xzf .tarballs/foliwake-indexed-file-*.tgz -C .bootstrap
cd .bootstrap/package
npm pkg set version=0.0.1-bootstrap.0
npm publish --dry-run --access public --provenance=false --tag bootstrap     # read the list of files
npm login                               # in the browser, with two-factor authentication
npm publish --access public --provenance=false --tag bootstrap
cd ../.. && rm -r .bootstrap
```

A package that depends on other packages of this repository has their versions in its `package.json`: they must be on
npm. Then, on npmjs.com, in the settings of the new package:

1. Trusted Publisher → GitHub Actions, with the values above. Merge the "Version packages" pull request and approve
   the `publish` job within 2 days.
2. After the release: `npm view <package> dist-tags` must show the new version as `latest`. Then
   `npm deprecate <package>@0.0.1-bootstrap.0 "Placeholder: install the latest version."`, and
   `npm dist-tag rm <package> bootstrap`.
3. Settings → Publishing access: require two-factor authentication and disallow tokens. The trusted publisher goes on
   working.

# Contributing

- Work on a branch and open a pull request into `main`; `main` is only changed through pull requests (the first
  import of the history excepted). CI (`.github/workflows/ci.yml`) must pass: the changeset check, build,
  typecheck, tests, tarball hygiene and `npm publish --dry-run`.
- Never use `[skip ci]` (or any other skip marker) on a commit that lands on `main`: a release tag points at a
  `main` commit, and every such commit must have been checked.
- Before pushing: `pnpm install --frozen-lockfile && pnpm typecheck && pnpm test`. When a public export or its
  TSDoc changes, run `pnpm packages:reference` and commit the regenerated README section.
- Every pull request that changes a package adds a changeset: `pnpm changeset` (choose the packages and the bump,
  write what changes for their users; breaking changes start with **BREAKING**). A change users never see (tests,
  docs, tooling inside a package) adds an empty one: `pnpm changeset --empty`. CI fails a pull request that
  changes `packages/**` without a changeset. `CHANGELOG.md` files are written from the changesets by the
  "Version packages" pull request; do not edit their entries by hand. The packages keep one shared version
  (`tools/packages.mjs` lists them; `fixed` in `.changeset/config.json`).
- Dependencies are pinned exactly (`test/packages-dist.test.js` checks it); `pnpm-lock.yaml` is committed.
- No secrets, `.env` files, local paths or internal host names in commits or packages; the tarball hygiene
  check refuses them in what is published.
- The packages talk to a Foliwake origin over HTTP only. The one exception is `@foliwake/cli`'s `foliwake docker …`
  and `dev` without the engine: they drive this computer's own `docker` CLI (the engine itself runs in the
  Foliwake image). Tests that need a real Foliwake engine live in the engine repository and run there against the
  published packages; tests here use stub origins, and a fake `docker` (test/helpers/fake-docker.js,
  test/fixtures/fake-docker-bin/).
- `@foliwake/block-kit`: the kit is written in TypeScript (`packages/block-kit/src/block-kit.ts`, its public
  types included); tsc compiles it to one readable ES2023 module whose only import is the dynamic one of the
  vendored `./lit-html.js`, kept as `dist/block-kit.debug.js`. `dist/block-kit.js`, the file the engine copies
  as it is into every code release, is its minified copy (`tools/minify-kit.mjs`, Terser): the same exports and
  behaviour, and the URL `./lit-html.js` as written; the browser tests run against it. No source map is shipped
  (the tarball check refuses them); read or step through the debug copy instead. The declarations are
  generated (`block-kit.d.ts`, `index.d.ts`; the standalone `foliwake.d.ts` by `tools/block-kit-declaration.mjs`).
  `lit-html.js` is vendored JS, copied as written. `src/lit-html.d.ts` types the kit's import of lit-html.
- `packages/client/src/indexed-file/format/` is the reading half of the engine's implementation of the indexed file
  format, copied by `pnpm indexed-file:sync <engine checkout>` with the format's golden vectors; never edit it here.
  A change of the format is made in the engine, then synced. `packages/client/indexed-file-format.json` records the
  engine commit and the checksums; `test/indexed-file-format.test.js` checks them. Before a release, sync from the
  engine's `main`, so that its fixes of the format code are in. `node tools/indexed-file-engine-check.mjs <built engine
  checkout>` runs the reader in Chrome against the engine's preview, live and development servers.
- `packages/cli/src/files/data-kinds.ts` is the list of data file kinds that `foliwake preview` sends, written by
  `pnpm data-kinds:sync <built engine checkout>` from the engine's registry; never edit it here. Before a release, run
  `node tools/data-kinds-sync.mjs <built engine checkout> --check` against the engine's `main`. `foliwake preview` also
  says when a server has a kind that the list lacks.
- `packages/cli/src/files/local/` is the local half of the engine's `foliwake asset` commands (the caches of files and
  hashes, the pointer file and its `.gitignore` line), copied by `pnpm asset-files:sync <engine checkout>`; never edit
  it here. Both repositories are under Apache-2.0. One import is changed: `fileDigest` comes from this package.
  `packages/cli/asset-files.json` records the engine commit, the licence, the change and the checksums;
  `test/cli-asset-files.test.js` checks them. Whether the engine has changed since is checked before a release
  (`--check`, RELEASING.md), since both commands use one cache folder.
- `packages/cli/src/files/mp4/` is the engine's check of a video (the boxes of an MP4 file), copied by
  `pnpm video-check:sync <engine checkout>`; never edit it here. One import is changed: a file is read through
  `files/held-file.ts`. `packages/cli/video-check.json` records the engine commit, the licence, the change and the
  checksums; `test/cli-video-check.test.js` checks them. Before a release, `--check` (RELEASING.md).
- `packages/cli/src/files/svg-check/` is the engine's check of an SVG picture (with the file of its limits), copied by
  `pnpm svg-check:sync <engine checkout>`; never edit it here. Nothing in it is changed. It reads the XML with `saxes`,
  in the version the engine pins. `packages/cli/svg-check.json` records the engine commit, the licence and the checksums;
  `test/cli-svg-check.test.js` checks them. Before a release, `--check` (RELEASING.md).
- `packages/create-foliwake/skills/foliwake-authoring/` is the engine's agent skill for pages and blocks, which
  create-foliwake copies into every new project (`.agents/skills/`, with an `AGENTS.md`); never edit it here. A change
  is made in the engine (`skills/foliwake-authoring/`), then copied: `pnpm skill:sync <engine checkout> [ref]`, or
  `pnpm skill:sync --github <commit>` without a checkout. `packages/create-foliwake/agent-skill.json` records the
  engine commit and the checksums; `test/create-agent-skill.test.js` checks them. Before a release, `--check` against
  the engine's `main` (RELEASING.md).
- `packages/site-check/src/engine/` is the engine's check of models and collections (`parseModel`, `parseCollection`,
  `checkCollectionSite` of its package tabular-core, and the modules of tabular-core and indexed-file they import),
  copied by `pnpm structured-content:sync <engine checkout> [ref]`; never edit it here. Those packages are not
  published, so they are copied, and the three imports of `@foliwake/indexed-file` name the copied modules.
  `packages/site-check/structured-content.json` records the engine commit, the licence, the changes, the checksums
  and the version of `re2js` the engine uses; `test/site-check-collections.test.js` checks them. Before a release,
  `--check` against the engine's `main` (RELEASING.md).

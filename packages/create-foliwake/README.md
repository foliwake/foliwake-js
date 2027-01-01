# create-foliwake

Part of [Foliwake](https://foliwake.org), which publishes websites from Drupal, Google Docs, Google Drive or Git as
fast, finished pages that keep running without the CMS.

<!-- usage -->

Creates the code repository of a Foliwake site: blocks, styles, a few local sample pages, quick tests and the
GitHub workflows that connect it to the platform.

```sh
npm create foliwake@latest my-site
npx create-foliwake@latest my-site
pnpm create foliwake my-site
yarn create foliwake my-site
bun create foliwake my-site
```

In a terminal it asks for what the options leave open (folder, template, React, Storybook, whether to install
Storybook's packages, Git). Without a terminal, or with `--no-interactive`, it uses the defaults: folder
`foliwake-site`, template `minimal`, no React, no Storybook, a Git repository with a first commit.

| Option | What |
| --- | --- |
| `[folder]` | the new project's folder (default `foliwake-site`; `.` for the current folder) |
| `--template minimal\|examples` | `minimal`: one page, one block; `examples`: two pages, three blocks, one with JavaScript |
| `--template <demo>` | a demo of the Foliwake showroom, such as `australia`; downloaded ([below](#start-from-a-demo)) |
| `--site <id>` | the site id on your Foliwake server, if you know it (used in the README and local configuration); a site the server creates for you needs at most 12 lowercase letters, digits and single inner hyphens, starting with a letter |
| `--react` / `--no-react` | React and ReactDOM vendored in `scripts/vendor/` (shipped with this package; nothing is downloaded) and a React example block |
| `--storybook` / `--no-storybook` | Storybook for the blocks; `npm run stories` needs the Foliwake CLI |
| `--install` / `--no-install` | install the npm packages (only Storybook has any) with the package manager that ran create |
| `--git` / `--no-git` | a Git repository (branch `main`) and a first commit with your own Git identity |
| `--overwrite` \| `--keep-existing` | the folder is not empty: remove its files (`.git` is kept), or add the project next to them |
| `--interactive` / `--no-interactive` | ask for missing values (default: only in a terminal) |

Exit status:

- `0`: created.
- `1`: the project was written, but a step after that failed (Git, or removing replaced files), and what to do is
  printed. Or the template failed its checks: then nothing was written, and the message says so.
- `2`: refused input, or a demo that could not be read or used. Nothing was written.
- `130`: cancelled. Nothing was written.

## Start from a demo

```sh
npm create foliwake@latest my-australia -- --template australia
npx foliwake create my-australia --template australia
```

A demo is a complete site: pages, blocks, data and a guide (`HOW-IT-IS-MADE.md`). The demos are folders of one
repository on GitHub, `foliwake/foliwake-showroom`. The command downloads the latest state of its default branch and
takes one folder out of it; Git is needed only for your first commit. The package name and the site id come from your
folder's name. An unknown name is answered with the list of demos.

- `--react`, `--storybook` and `--install` are refused: a demo comes as it is.
- A demo must pass the checks of this version of the command, and its `foliwake.config.json` must be one that
  `foliwake dev` can show without an account (the part of the format that is accepted is below). Otherwise nothing is
  written.
- Only plain files are taken: no links, no path outside the new folder, no path twice, at most 1,000 files and 50 MiB
  for a demo. All of this is checked before a folder is touched. Nothing of the download is run.
- The download may take 120 seconds and 50 MiB. Reading it afterwards is bounded by size, not by time.
- `FOLIWAKE_SHOWROOM_ARCHIVE` names another address of the archive (a `.tar.gz`), for example a mirror. Behind a proxy,
  set `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`.

A folder can be taken when it has a `template.json`, which is data for this command and is not copied:

```json
{
  "leaveOut": ["content/audio"],
  "note": "The recorded voice is not free to reuse. HOW-IT-IS-MADE.md, section 6, says how to record your own."
}
```

Both keys are optional. `leaveOut` lists files and folders that a copy does not get, for example because of their
licence. `note` is one line for the person who made the copy.

Foliwake refuses a page that links a missing file, so one form of link is left out together with its file:

```md
Text above.

[Listen to this chapter](./audio/before-1788.mp3)

Text below.
```

It is a paragraph of its own that is only the link, with a plain relative path, and not part of a list, a quotation
or a table. The rest of the file stays as it is, byte for byte. Navigation is never touched: `/page`, `https://…`,
`#part`, a name from a link table, or a relative address that is no file of the demo, such as `audio/news`. The command reads Markdown with the parser that Foliwake uses for pages, so code
and escaped text are no links. It refuses the demo, so that no copy has a broken page, when a Markdown file

- links a left-out file in any other way: inside a text, as an image, with a reference;
- has a relative address with a `%`, a backslash or a space, which does not say plainly which file it means;
- has raw HTML other than comments;
- names a left-out file in its front matter, or has a `%` or a backslash there;
- would read differently without the paragraph, for example because two lists would become one;
- is larger than 2 MiB.

None of this applies to a demo that leaves nothing out.

The `foliwake.config.json` of a demo may use one site with `code` `{ "root": "." }`, one `local-markdown` source that
owns `/`, its `settings.root` written as `content` or `./content`, `mappings` with `match` and `path` (at most one
`{name}` in each part of `match`), `files.allow`, and `collections` as the engine takes it: `{}`, which reads the
tables of the demo's collections. Any other key or value is refused. The models and collections themselves
(`models/`, `collections/`) are code: they are copied and checked like the blocks.

A rule may also keep one file of the pages' folder from being a page, as the engine writes it:
`{ "match": "showroom.md", "ignore": true }`. Its `match` names one Markdown file, without `{name}`, and `leaveOut`
must leave that file out (`content/showroom.md` here). The copy does not get the rule, because it does not get the
file. At least one rule with `path` remains.

### Limitations

- The command does not know whether your engine (the Docker image that `foliwake dev` runs) is new enough for a demo.
  If `foliwake dev` refuses the demo's configuration, update the image: `docker pull ghcr.io/foliwake/foliwake:main`.
  The guide of each demo names the versions it was written with.
- A demo always comes from the latest state of the showroom. An older state cannot be chosen.
- There is no `--json`: what the command prints is for people, and only the exit status is meant for scripts.

## What it guarantees

- Nothing is written before every check passed: the planned files are checked with
  [`@foliwake/site-check`](https://www.npmjs.com/package/@foliwake/site-check), the checks the platform runs, and
  must be clean (no errors, warnings or notes).
- The files are written as one transaction: on a failure nothing of the run stays, and `--overwrite` puts the
  original files back. Nothing is written through a symbolic link, Git metadata is never a destination, and a
  folder holding other repositories is never cleared.
- No network with the built-in templates: the starters, React, the agent skill and the checker come with the
  package. The only downloads are a demo and Storybook's packages, each only when you ask for it.
- The first commit stages only the project's files and uses your Git identity; inside an existing repository
  no repository is created.

## The project

Without anything installed: `npx @foliwake/site-check` checks the code (the "Frontend checks" workflow runs it,
pinned to the version this package was released with), and `node --test "tests/*.test.mjs"` runs the quick
tests. Push the repository to GitHub and connect it to your site in the Foliwake admin: every branch gets a
preview. For editors, create writes the types of `@foliwake/block-kit` and the JSON Schema of block definitions
into `.foliwake/` (git-ignored). The project's `README.md` has the details.

For coding agents, every project (a demo too) gets the engine's skill for pages and blocks in
`.agents/skills/foliwake-authoring/` and an `AGENTS.md` that tells agents to read it before they write a page or a
block; a demo's own `AGENTS.md` keeps its text and gets one section. The skill comes with this package: a newer
create-foliwake brings a newer copy.

Some features need [the Foliwake CLI](https://docs.foliwake.org/guide/quickstart#install-the-cli):
`npm i -g foliwake` (its `foliwake dev` runs the engine in Docker). Without it you do not get a local preview (`foliwake dev`), the local block
catalog (`/_dev/blocks`), `npm run stories` (Storybook renders the block examples with the CLI), the page checks
(`foliwake page check`) or the types of each block's own fields (`.foliwake/types/blocks/`). The branch preview
on the platform shows pages and block examples instead.

## API

`createProject(request, io)` is the same run without its report, for a wrapper that adds its own steps (the Foliwake
CLI's `foliwake create`): only the line about a demo's download is written, to `io.stderr`. `printResult` prints the
report, and `nextSteps` gives its last part. `create-foliwake/starters`
gives the starter files (`starterFile(layer, path)`, `layerFiles`, `vendoredReact`, `agentSkillFiles`).

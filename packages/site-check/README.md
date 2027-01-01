# @foliwake/site-check

Part of [Foliwake](https://foliwake.org), which publishes websites from Drupal, Google Docs, Google Drive or Git as
fast, finished pages that keep running without the CMS.

<!-- usage -->

`@foliwake/site-check` holds the checks the Foliwake platform runs on a site's code repository: block
definitions, page templates, `site.yaml`, `query.yaml`, `access.yaml`, `robots.txt`, reference tables, models and
collections,
the component descriptor, the layout of the code folders and the references of scripts and stylesheets. The
platform runs exactly this code before its own steps, so a problem found here has the same code, text and fix
locally and on the server.

What it does not do: render block examples or pages, or derive a collection from its table. That needs the engine
(`foliwake page check` and `foliwake collection check` locally, or the branch preview on the platform).

## CLI

```sh
npx @foliwake/site-check [dir] [--json | --format text|json|github] [--strict] [--quiet]
```

`pnpm dlx`, `yarn dlx` and `bunx` work the same way; the command installed with the package is
`foliwake-site-check`. It checks the folder (default: the current one) the way the platform checks a commit of
it, including files that are not committed yet:

```text
@foliwake/site-check 0.3.0 — site code in . (HTML contract 2)
components/quiz/quiz.json:5:7 error BLOCKS_PACK_INVALID quiz /fields/1/type: Unknown field type "choice".
    fix: Use one of: text, heading, list, choices, quote, image.
scripts/old.ts:1:1 info CODE_PATH_IGNORED: .ts is not a code file type; the platform never captures this file.
    fix: Rename or move it if a page needs it; otherwise ignore this note.
17 files would be captured (components/, scripts/, …, site.yaml): 1 error, 0 warnings, 1 note.
Block examples and pages are rendered only by the engine: `foliwake page check` locally, or the branch preview on the platform.
```

- Exit status: `0` no errors (warnings and notes allowed), `1` errors (with `--strict`, warnings too), `2` a
  usage error or `dir` is not a folder.
- `--quiet`: only the problems and the summary line (no header, no notes, no closing line).
- `--format github`: one GitHub Actions annotation per diagnostic (`::error file=…,line=…,col=…,title=CODE::…`;
  warnings `::warning`, notes `::notice`), then the summary line. In a workflow:
  `npx -y @foliwake/site-check@0.3.0 . --format github`.
- `--json` (or `--format json`): one object, schema `foliwake-site-check/1`:

  ```json
  { "schema": "foliwake-site-check/1", "version": "0.3.0", "htmlContract": 2, "root": "/abs/path",
    "captured": ["components/quiz/quiz.json", "…"], "ignored": [{ "file": "scripts/old.ts", "reason": "…" }],
    "diagnostics": [{ "code": "…", "severity": "error", "file": "…", "line": 5, "column": 7,
                      "component": "quiz", "field": "/fields/1/type", "message": "…", "fix": "…" }],
    "errors": 1, "warnings": 0, "notes": 1 }
  ```

A site that passes can still be refused by the platform for what only the engine checks: block examples or
pages whose content does not fit a block's fields, or a commit with uncommitted inputs.

## Library

```js
import { checkSiteCode, formatDiagnostic, hasErrors } from '@foliwake/site-check';

const result = await checkSiteCode('.');
for (const diagnostic of result.diagnostics) console.log(formatDiagnostic(diagnostic));
process.exitCode = hasErrors(result.diagnostics) ? 1 : 0;
```

- `checkSiteCode(dir, options?)` reads a folder the way the platform captures a commit of it: the regular files
  under `components/`, `scripts/`, `styles/`, `templates/`, `references/`, `editor/`, `models/` and `collections/`
  with a code file type, the block example files, and `site.yaml`, `query.yaml`, `access.yaml` and `robots.txt` at
  the root.
  Other files under those folders are listed in `ignored` with a `CODE_PATH_IGNORED` note. Nothing else is read
  (`content/` never is).
- `checkCodeRelease(files, options?)` checks the captured files themselves (a `Map` of posix path → bytes).
- Both resolve to `{ diagnostics, siteCode, query, access, collections, captured, ignored }`; the diagnostics are
  sorted. `collections` is the checked models and collections, or null when there are none or they are refused.
- Options: `htmlContract` (default `HTML_CONTRACT`), `engineFiles` (the engine's files a release holds under
  `_foliwake/`), `catalogueComponents` (the names a hand-written `components/components.json` must declare).

Finer entries: `site-code` (the reader: block pack, descriptor, templates, `site.yaml` default, reference
tables), `blocks/pack`, `blocks/schema` (the JSON Schema of a block definition), `blocks/examples`,
`blocks/editor-config`, `references/tables`, `collections` (models and collections: `checkCollections`),
`code-references`, `descriptor-check`, `urls`.

## Models and collections

Structured content: `models/<name>.json` (`foliwake-model/1`, the fields of one kind of entity) and
`collections/<name>.json` (`foliwake-collection/1`, where its rows come from and what is public). They are checked by
the engine's own code, copied from it, so a file refused here is refused by the engine with the same code, message
and JSON path:

```text
collections/events.json:3:3 error COLLECTION_CONFIG_INVALID /model: $.model: there is no models/event.json
```

- Each file is checked on its own first, and every refused file reports its first problem (the engine stops at the
  first one). When every file passes, they are checked together: a collection's model exists, its mapping, row rule
  and scope name fields of that model, a `ref` field points at a collection whose model has a key and a display, and
  every output reads public fields only (`COLLECTION_NOT_PUBLIC`).
- One name is a reference kind or a collection, never both: `references/<name>.json` next to
  `collections/<name>.json` is refused (`COLLECTION_CONFIG_INVALID`), as by the engine, until reference kinds move to
  collections.
- `field` is the JSON pointer of the refused part (`/fields/2/pattern`); the message starts with the engine's JSON
  path of it (`$.fields[2].pattern`).
- The table of a collection is a source of the site, not site code: whether it exists and its rows fit the model is
  checked by the engine (`foliwake collection check`).

## Sitemap

A site asks for its sitemap with one line of `site.yaml`, checked by the engine's rules:

```yaml
sitemap: true                            # at /sitemap.xml
```

```yaml
sitemap: { target: /news/sitemap.xml }   # for a section of a larger site
```

- `target` ends in `.xml` and is a normalised lower-case path outside the reserved prefixes (`/code`, `/media`, …),
  and not one where code and media files are served under an asset prefix (`/news/_fw/code/…`). It has at most 194
  characters: the sitemap is an index of numbered parts beside it (`/news/sitemap-1.xml` to `/news/sitemap-50000.xml`),
  and each of them is an address of at most 200 characters too.
- Any other value (`false`, a path, `{}`) and any other key (`source`, `origin`) is refused (`SITE_CONFIG_INVALID`).
  `parseSiteConfig` returns `sitemap: { target }`; the field is absent when the file does not have the key.
- `sitemap` in `query.yaml` is refused (`QUERY_CONFIG_INVALID`), whatever it holds, with the text of the engine:
  "the sitemap is a setting of site.yaml now and needs no index. Remove `sitemap` here and write `sitemap: true` in
  site.yaml, or `sitemap: { target: /<path>.xml }`". As in the engine, it is named once the rest of the file is right.
  `parseQueryConfig` returns no `sitemap` any more.
- **Which engine.** These are the rules of the engine from 1 January 2027 on, the first whose sitemap is the line of
  `site.yaml`. An older engine uses only the line in `query.yaml` and refuses `sitemap` in `site.yaml`: before 31
  December 2026 as an unknown key, the engine of 31 December 2026 as not available yet. Update every server that
  publishes the site first, and release the changed code right after it. For a site that stays on an older server, pin
  the version of this package before the change (`npx -y @foliwake/site-check@0.31.0`): the check has no option for an
  older engine.
- The check cannot tell whether there will be a sitemap: that also needs the site's live address and no `deny` of
  `access.yaml` over the sitemap. The engine says it when the code is prepared (`SITEMAP_NOT_SHOWN`, a warning) and in
  the result of each release.

## Languages and robots.txt

Two things of the site code are checked by the engine's own code, copied from it (`pnpm site-formats:sync`), so a file
refused here is refused by the engine in the same words.

```yaml
languages:
  default: en                              # optional: for readers of no listed language
  folders: { /: en, /de: de, /uk: en-GB }  # a folder of the site, and whom its pages are for
```

```yaml
languages:
  endings: { /en: en, /ru: ru }            # for a site whose addresses end with the language
```

- `languages` in `site.yaml` has `folders` or `endings`, one of the two, with 2 to 100 paths. A path is `/` or
  lower-case segments such as `/de` or `/shop/fr`. A tag is a language with an optional script and country (`de`,
  `zh-Hant`, `en-GB`, `sr-Latn-RS`), each from its ISO list (639-1, 15924, 3166-1); capitals do not matter, and a
  tag is named once. `default` is one of the tags of the list. Anything else is refused (`SITE_CONFIG_INVALID`).
- `parseSiteConfig` returns `languages: { at, folders, default }` with every tag in its one spelling; the field is
  absent when the file does not have the key. `at` is `start` for `folders` and `end` for `endings`.
- `robots.txt` at the root of the site code is a file of the code release, by this exact name. It is text in UTF-8 of
  at most 512,000 bytes, the most that the large search engines read; an empty file is fine. Another one is refused
  (`ROBOTS_FILE_INVALID`). What its lines say is not checked.
- Which pages belong together, and whether a page's `lang` fits its folder, is known only with the pages: the engine
  says it at a preview and a release.
- **Which engine.** These are the rules of the engine from 1 January 2027 on. An older engine refuses `languages` in
  `site.yaml` as an unknown key, and does not take `robots.txt`: the file is left out of the code release without a
  word, and the site serves none. Update every server that publishes the site first.

## Formats

`@foliwake/site-check/formats/*` are pure modules: no Node imports, no file system, no network. They describe
the files an author writes and are shared with the platform's delivery.

| Entry | What |
| --- | --- |
| `formats/constants` | `HTML_CONTRACT`, `AUTHORING_DIALECTS`, `RESERVED_PREFIXES`, name patterns, `SITE_ID` |
| `formats/code-files` | the file types of site code: `CODE_FILE_EXTENSIONS`, `CODE_ASSET_TYPES`, `isCodeExtension` |
| `formats/layout` | what a code release captures (`CODE_ROOTS`, `CODE_ROOT_FILES`, `isCapturedInput`), the required and the generated files, `CODE_LIMITS` |
| `formats/yaml` | the strict YAML reader: no tags, anchors, aliases, merge keys, duplicate keys or extra documents |
| `formats/site-config` | `site.yaml` (`authoring`, `pageImage`, `delivery`, `links`, `blocks`, `head`, `chrome`, `redirects`, `sitemap`, `languages`): `parseSiteConfig`, `DEFAULT_SITE_CONFIG` |
| `formats/query` | `query.yaml` (`foliwake-query/1`, indexes only): `parseQueryConfig`, the bounded glob grammar and matching |
| `formats/access` | `access.yaml`: `parseAccessConfig`, `isOpenPath` |
| `formats/templates` | page templates (`foliwake-templates/1`): definitions, the registry and the page rules |
| `formats/descriptor` | `components/components.json`: `validateDescriptor` |
| `formats/diagnostics` | the diagnostic form, the severity of each code, sorting and the terminal form |
| `formats/json-position` | `jsonPointerPosition`: the line and column a JSON pointer names in a file |

## Diagnostics

Every problem is one object with these keys, always present and in this order:

```json
{ "code": "BLOCKS_PACK_INVALID", "severity": "error", "file": "components/quiz/quiz.json", "line": 5,
  "column": 7, "component": "quiz", "field": "/fields/1/type", "message": "…", "fix": "…" }
```

`severity` is `error` (blocks a code release), `warning` (reported, never blocking) or `info` (a note). The
terminal form is `file:line:col severity CODE [component] [field]: message`, with the fix on the next line.
For a JSON file `field` is a JSON pointer into it; for a YAML file, a field path.

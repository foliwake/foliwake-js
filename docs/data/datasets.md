# Data files on a page

A page can link a data file, and the code of a block can read it.
The file is published together with the page. There is no database and no API behind it.

This guide goes from a small table to a page that shows its records.
[Read an indexed file](/data/indexed-files) then covers every way to read, what a read costs, and each error.

## Which kind of file

| | A small file, loaded whole | An indexed file (`.fwix`) |
| --- | --- | --- |
| Use it when | the page needs all of it | the page needs a few records out of many |
| Formats | `.geojson`; `.csv`, `.json`, `.txt` | `.fwix`, built from CSV or JSONL |
| The browser reads | the whole file with `fetch` | the first 64 KiB, then one small part per lookup |
| Finds records by | anything: your code has all the data | the key only |
| Size limit of a site | 5 MB; can be raised to 50 MB | 100 MB; can be raised to 2 GB |

The higher limits are the defaults of a Foliwake server; its operator can set others.

Two real files from the [Foliwake showroom](https://showroom.foliwake.org) ([source](https://github.com/foliwake/foliwake-showroom)):

| File | Size | What a visitor's browser reads |
| --- | --- | --- |
| Borders of a [map of Australia](https://showroom.foliwake.org/australia), GeoJSON | 282 KB | all of it, once |
| 2,320,725 [chess positions](https://showroom.foliwake.org/chess), `.fwix` | 31.5 MB | 64 KiB to open it, then about 12 KB for each position |

If the whole file is small enough to load, load it whole. It is less work, and your code can filter and sort as it likes.

## What you need {#versions}

- **Version 0.16.0 or newer** of `foliwake` and of the `@foliwake/*` packages. Version 0.15.0 cannot read `.fwix` files
  from code and does not send them to a server.
- **The server image of 16 December 2026 or newer.** The example was run with that one. Update a server you already have with `foliwake docker update`,
  and the copy on your computer with `docker pull ghcr.io/foliwake/foliwake:main`.

Two things need more:

| To do this | You need |
| --- | --- |
| Build and check a `.fwix` file (`index build`, `index verify`) | the engine's own command. The npm command does not have it; the server image does, and the example runs it there |
| A `.fwix` file over 64 MiB | a server that keeps its sites in an S3-compatible store. A server with a local folder, the default, refuses the file |

The format of `.fwix` files is a draft. A later version may ask you to build your files again.

## Example: from a table to a page

You need Node.js 22.22 or newer, Docker and the [Foliwake CLI](https://docs.foliwake.org/guide/quickstart#install-the-cli).
Start with a new site:

```sh
npm create foliwake@latest airports
cd airports
mkdir -p data content/data components/airport scripts/vendor
```

### 1. The table

```csv
code,name,country,runways
BER,Berlin Brandenburg,DE,2
FRA,Frankfurt,DE,4
MUC,Munich,DE,2
TBS,Tbilisi,GE,1
MEL,Melbourne,AU,2
SYD,Sydney,AU,3
```

Save it as `data/airports.csv`. It stays outside `content/`, because only the built file belongs to the page.

### 2. What may be published

A dataset document says which columns are exported, that the rows are public, and by which key each file is sorted.
Save this as `data/airports.dataset.json`:

```json
{
  "datasets": [
    {
      "name": "airports",
      "columns": [
        { "name": "code", "type": "string", "required": true },
        { "name": "name", "type": "string" },
        { "name": "country", "type": "string", "required": true },
        { "name": "runways", "type": "int" }
      ],
      "public": { "acknowledge": "every row of airports is public" },
      "files": [
        { "name": "airports", "key": ["code"], "tag": "airports/1" },
        { "name": "airports-by-country", "key": ["country", "code"], "tag": "airports-by-country/1" }
      ]
    }
  ]
}
```

- A column that is not listed is not exported.
- `key` names the columns that find a record. No two rows may have the same key.
- `tag` is your name for the content and its version. Code checks it, so change it when you change the columns.
- Each file answers one kind of question. This document describes two: by code, and by country.
- When only some rows are public, name the column that says so:
  `"public": { "when": { "column": "is_public", "equals": "true" } }`.

### 3. Build the file

`index build` is in the server image, so run it from there.
`--config` is needed, because the image names a configuration of its own:

```sh
docker run --rm -v "$PWD":/site -w /site ghcr.io/foliwake/foliwake:main \
  index build data/airports.csv --config foliwake.config.json \
  --dataset data/airports.dataset.json --file airports --out content/data/airports.fwix
```

The first run stops on purpose, and shows what would become public:

```text
Error: SCHEMA_NOT_ACCEPTED: dataset "airports": the schema digest is
sha256:279ebf2c28023c0a27de7d65a670bc7c913a8b6b6e6fbdd8d20dcad696c90c02
(the document has no acceptedSchema). It exports:
  code: string
  name: string
  country: string
  runways: int
  file airports: key code:string; row-json/1; columns code, name, country, runways
  file airports-by-country: key country:string, code:string; row-json/1; columns code, name, country, runways
Review it, then copy the digest into acceptedSchema to accept it (P8).
```

Read the list. If all of it may be public, add the digest to the document, above `"files"`:

```json
"acceptedSchema": "sha256:279ebf2c28023c0a27de7d65a670bc7c913a8b6b6e6fbdd8d20dcad696c90c02",
```

Run the same command again:

```text
Built /site/content/data/airports.fwix: dataset airports, file airports
  rows read 6, not public 0, records 6
  1 blocks, 1 index level(s), 582 bytes; whole check passed
  columns: code, name, country, runways
  schema sha256:279ebf2c28023c0a27de7d65a670bc7c913a8b6b6e6fbdd8d20dcad696c90c02;
  secret check: 0 credential value(s) of /site/foliwake.config.json
```

A change of the columns, the keys or the tags gives another digest, and you are asked again. New rows do not.

On Linux the container writes as user id 1000. If yours is another one, make `content/data` writable for it:
the command does not run with `--user`.

### 4. Allow the kind of file

In `foliwake.config.json`, add `files` to the site's entry, beside `"code"`:

```json
"files": { "allow": ["indexed"] },
```

| Setting | Files a page may link |
| --- | --- |
| no `files` | none |
| `"files": {}` | GeoJSON and MP3 |
| `"files": { "allow": ["text"] }` | also CSV, JSON and text |
| `"files": { "allow": ["indexed"] }` | also `.fwix` |

If the kind is not allowed, the check of the page says `"link" is not supported in block fields yet`.
That message does not name the setting.

### 5. The page

The block holds an ordinary link. Save this as `content/airports.md`:

```md
---
id: airports
path: /airports
title: Airports
authoring: blocks-v3
---

# Airports

:::airport

[All airports](./data/airports.fwix)

:::
```

### 6. The reader

The browser loads a block's files as they are, and a block can import only files of the site and `@foliwake/block-kit`.
So bundle the reader into one file of the site, once, and commit it:

```sh
npm install --save-dev @foliwake/client esbuild
npx esbuild @foliwake/client/indexed-file --bundle --format=esm --outfile=scripts/vendor/indexed-file.js
cp node_modules/@foliwake/client/LICENSE scripts/vendor/indexed-file.LICENSE.txt
```

The bundle is about 27 KB with gzip, or 20 KB when you add `--minify`.
Only pages with a block that imports it load it.

### 7. The block

`components/airport/airport.json`:

```json
{
  "$schema": "../../.foliwake/schemas/block-1.schema.json",
  "label": { "en": "Airport" },
  "fields": [{ "name": "data", "type": "text", "label": { "en": "Link to the data file" } }]
}
```

`components/airport/airport.css`:

```css
@layer blocks {
  [data-component="airport"] {
    & output { display: block; margin-top: 0.5rem; }
  }
}
```

`components/airport/airport.js`:

```js
import { defineBlock, html } from '@foliwake/block-kit';
import { dataLinks, openIndexedFile } from '../../scripts/vendor/indexed-file.js';

export default defineBlock('airport', (fields, ctx) => {
  const link = dataLinks(ctx.root).find(({ name }) => name === 'airports.fwix');
  if (!link) return; // the page shows what the author wrote

  const answer = ctx.state('Type a code, for example TBS.');
  let opening = null;
  let lookup = new AbortController();

  async function openFile() {
    opening ??= openIndexedFile(link.url, { accept: ['airports/1'] });
    try {
      return await opening;
    } catch (error) {
      opening = null; // the next lookup opens the file again
      throw error;
    }
  }

  async function show(code) {
    lookup.abort(); // the visitor typed on: the last answer is not needed any more
    lookup = new AbortController();
    if (code.length < 3) return;
    const { signal } = lookup;
    try {
      const file = await openFile();
      const airport = await file.get([code], { signal });
      answer.value = airport ? `${airport.name}, ${airport.country}. Runways: ${airport.runways}` : `No airport ${code}.`;
    } catch (error) {
      if (signal.aborted) return;
      answer.value = 'The airports cannot be read now.';
      console.warn(error);
    }
  }

  ctx.render(() => html`
    <label>Airport code
      <input maxlength="3" @input=${(event) => show(event.target.value.toUpperCase())}>
    </label>
    <output>${answer.value}</output>`);
  return () => lookup.abort();
});
```

### 8. See it

```sh
foliwake dev
```

Open `http://127.0.0.1:3000/airports` and type `tbs`. The page says `Tbilisi, GE. Runways: 1`.
Type `xxx`, and it says `No airport XXX.`
Without JavaScript the page still shows the link, as the author wrote it.

This file is so small that the first request brings all of it.
With a larger file the code stays the same, and each lookup reads a small part.

## A small file, loaded whole

The link works the same way, and the code needs no reader. This is a whole block for
`[Places](./data/places.geojson)`, on a site with `"files": {}`:

```js
import { defineBlock, html } from '@foliwake/block-kit';

async function loadPlaces(root, signal) {
  const links = [...root.querySelectorAll('a[data-file]')];
  const link = links.find(({ dataset }) => dataset.fileName === 'places.geojson');
  if (!link) return [];
  const response = await fetch(link.href, { signal });
  if (!response.ok) throw new Error(`places.geojson: status ${response.status}`);
  return (await response.json()).features;
}

export default defineBlock('places', async (fields, ctx) => {
  const places = await loadPlaces(ctx.root, ctx.signal);
  ctx.render(() => html`<p>${places.map(({ properties }) => properties.name).join(', ')}</p>`);
});
```

[The Australia demo](https://github.com/foliwake/foliwake-showroom/blob/main/demos/australia/components/australia-map/files.js)
loads its four map files like this. Your code decides what the visitor sees when the request fails.

## Find the file from code

Never write the address of a data file into your code. Read it from the link.

```html
<!-- foliwake dev -->
<a href="/media/data/airports.fwix"
   type="application/vnd.foliwake.fwix" data-file="indexed" data-file-name="airports.fwix">All airports</a>

<!-- preview and live -->
<a href="/media/9227834bbb96f9ec76384c241ec24223e6b988fe6ced3852c2a64417d45d223e.fwix"
   type="application/vnd.foliwake.fwix" data-file="indexed" data-file-name="airports.fwix">All airports</a>
```

On a published page the address is the SHA-256 of the file's bytes. That has three results:

- **Publishing.** New data gets a new address, and the page that links it changes with it.
  A visitor gets the new page with the new data, or the old page with the old data, never a mix.
- **Rollback.** The earlier page names the earlier file, so both come back together.
- **An open page.** A page that a visitor opened before you published goes on reading the earlier file.
  That file stays available while a release in the site's history names it.

`dataLinks(element)` lists the data links inside an element, in the order of the page:

| Field | Example | |
| --- | --- | --- |
| `name` | `airports.fwix` | the file's own name, the same in development and live; tell files apart by it |
| `title` | `''` | the title of the link, if the author gave one |
| `kind` | `indexed` | `geojson`, `audio`, `text` or `indexed` |
| `type` | `application/vnd.foliwake.fwix` | the media type |
| `url` | `https://…/media/9227….fwix` | where to load the file from; use it for nothing else |

`name` has no folder. Give two files on one page different names.

## Update the data {#update}

1. Change the table and build the file again, with the same command and the same `--out`.
2. Commit the table. A server takes everything outside `content/` from your last commit, and `foliwake preview`
   refuses uncommitted changes there.
3. Preview, look at the page, publish:

```sh
foliwake preview
foliwake publish
```

`preview` sends the new file with the page. The server checks the whole file before it accepts it.
In a folder that is linked to a site, `foliwake page check` checks the pages you sent last, not the files on your disk.

The folder must be linked to a site on a server: see
[the quickstart](https://docs.foliwake.org/guide/quickstart#_3-create-a-site). A site that you create from this folder
takes `files` from the last commit of `foliwake.config.json`. On a site that exists already, set it on the server:

```sh
foliwake site set files.allow '["indexed"]'
```

The value replaces the whole list. Name `text` too if the site uses it.

To take the last change back, page and data together:

```sh
foliwake release rollback
```

### A large file: keep a pointer in Git

A large file does not belong in Git. Upload it to the site, and commit a small pointer file in its place:

```sh
foliwake asset add content/data/airports.fwix
git add content/data/airports.fwix.ptr content/data/.gitignore
```

`asset add` writes `airports.fwix.ptr` beside the file, and adds the file itself to `.gitignore`.
The page goes on linking `./data/airports.fwix`. After each new build, run the command again and commit the new pointer.
If you forget, `preview` stops with `CONTENT_POINTER_MISMATCH`.

- If the file is in Git already, take it out once: `git rm --cached content/data/airports.fwix`.
- In another clone, `foliwake asset fetch --beside` brings the files back next to their pointers.

### A file over 64 MiB

- The server needs an S3-compatible store. Without one, `preview` and `asset add` stop with `FILE_STORE_NO_MULTIPART`.
- `preview` and `asset add` upload the file and wait while the server checks all of it. That takes seconds for
  70 MB and minutes for gigabytes.
- `foliwake dev` shows the page, but answers `404` for the file. Develop with a smaller file, and look at the large one
  in the preview.
- Above 100 MB, raise the limit of the site first:
  `foliwake site set files.limits.indexed.maxBytes 2000000000`.

The details are in the engine's guide to [data files](https://docs.foliwake.org/guide/writing-content#data-files).

## Limits

- **Public data only.** Everyone who can open the page can read every record of its files.
  A file over 8 MiB is sent in parts of at most 2 MiB, never in one download. That is no protection:
  anyone can copy the parts and put them together.
- **A rollback does not hide data.** An earlier file stays available while the site's history names it.
- **Lookups by key only.** An indexed file has no text search, no filter or order by another column, and no joins.
  For another kind of question, build another file from the same table.
- **Read only.** Code on a page cannot change a data file.
- **Sizes.** A record has at most 1 MiB, a key at most 8 parts and 1,024 bytes.
- **Input.** `index build` reads CSV and JSONL, also as `.gz`.
- **Columns that look personal** stop the build until you confirm them. This check reads names of columns, not values.

The engine's [list of limitations](https://docs.foliwake.org/reference/limitations) has the rest, with what is planned.
A plan is not a promise: build on what is there.

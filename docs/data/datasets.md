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
| The browser reads | the whole file with `fetch` | the first 64 KiB, then at most two small parts for each record it looks up |
| Finds records by | anything: your code has all the data | the key only |
| Size limit of a site | 5 MiB; can be raised to 50 MiB | 100 MiB; can be raised to 2 GiB |

The higher limits are the defaults of a Foliwake server; its operator can set others.

Two real files from the [Foliwake showroom](https://showroom.foliwake.org) ([source](https://github.com/foliwake/foliwake-showroom)):

| File | Size | What a visitor's browser reads |
| --- | --- | --- |
| Borders of a [map of Australia](https://showroom.foliwake.org/australia), GeoJSON | 282 KB | all of it, once |
| 159,494,129 [chess positions](https://showroom.foliwake.org/chess), `.fwix` | 2.1 GB | 64 KiB to open it, then about 27 KB for each position |

The first 64 KiB always hold the top of the file's index, whatever the size of the file. In a small file the browser
then needs one more part for a record, in a very large one two: a page of the index and the block with the record.

If the whole file is small enough to load, load it whole. It is less work, and your code can filter and sort as it likes.

## What you need {#versions}

- **Version 0.16.0 or newer** of `foliwake` and of the `@foliwake/*` packages. Version 0.15.0 cannot read `.fwix` files
  from code and does not send them to a server.
- **The server image of 16 December 2026 or newer.** The example was run with that one.
  Update a server you already have with `foliwake docker update`, and the copy on your computer with
  `docker pull ghcr.io/foliwake/foliwake:main`.

Two things need more:

| To do this | You need |
| --- | --- |
| Build and check a `.fwix` file (`index build`, `index verify`) | the engine's own command. The npm command does not have it; the server image does, and the example runs it there |
| A `.fwix` file over 64 MiB | a server with a [suitable S3-compatible store](#large). The default, a local folder, refuses the file |

The format of `.fwix` files is a draft. A later version may ask you to build your files again.

## Example: from a table to a page

You need Node.js 22.22 or newer, Docker and the [Foliwake CLI](https://docs.foliwake.org/guide/quickstart#install-the-cli).
Start with a new site:

```sh
npm create foliwake@latest airports
cd airports
printf '%s\n' '/data/*' '!/data/*.dataset.json' >> .gitignore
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

Save it as `data/airports.csv`, outside `content/`: only the built file belongs to the page.

Keep source tables out of Git. The `.gitignore` lines above do it for everything in `data/`, in any format and any
folder below it, except the dataset documents. The Foliwake command sends your last commit to the
server **with its whole history**. A table with private columns or rows would go with it.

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
        { "name": "name", "type": "string", "required": true },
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

- Only the columns listed here are exported. A column that is not `required` may be empty, and is then `null`.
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

You are asked again when the exported columns, their types, a key or the payload of a file change.

::: warning Not asked again
A change of `public`, `required` or a `tag` does not change the digest. If you edit the rule that says which rows are
public, check it yourself: the build does not stop.
:::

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
| `"files": { "allow": ["video"] }` | also `.mp4` |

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

  const prompt = 'Type a code, for example TBS.';
  const answer = ctx.state(prompt);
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
    const { signal } = lookup;
    if (code.length < 3) {
      answer.value = prompt;
      return;
    }
    try {
      const file = await openFile();
      const airport = await file.get([code], { signal });
      answer.value = airport
        ? `${airport.name}, ${airport.country}. Runways: ${airport.runways ?? 'unknown'}`
        : `No airport ${code}.`;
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
  if (!link) throw new Error('The block needs a link to places.geojson');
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
loads its four map files like this. When the setup of a block throws, the visitor sees what the author wrote, and the
console names the error. Catch the error if you want to show a message.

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
| `kind` | `indexed` | `geojson`, `audio`, `text`, `indexed` or `video` |
| `type` | `application/vnd.foliwake.fwix` | the media type |
| `url` | `https://…/media/9227….fwix` | where to load the file from; use it for nothing else |

`name` has no folder. Give two files on one page different names.

## Publish and update {#update}

**1. Commit the block, the reader and the settings.** The server takes the code from your last commit.
`preview` refuses changes of files that Git knows, but it says nothing about new files that you did not add.

```sh
git add .gitignore components scripts foliwake.config.json package.json package-lock.json data/airports.dataset.json
git status --short    # look for files that are still missing, and for files that should not be there
git commit -m "Add the airport block"
```

**2. Link the folder to a site that allows the kind.** Sign in with `foliwake login` first
([quickstart](https://docs.foliwake.org/guide/quickstart#_3-create-a-site)).
A new site takes `files` from the committed `foliwake.config.json`:

```sh
foliwake site create airports
```

A site that exists already keeps its own settings. Set the kind there; the value replaces the whole list:

```sh
foliwake site link airports
foliwake site set files.allow '["indexed"]'
```

**3. Preview, look at the page, publish.**

```sh
foliwake preview
foliwake publish
```

`preview` sends what is in `content/`, committed or not. Commit it too, except for large data files ([below](#pointer)).
The server checks the whole `.fwix` file before it accepts it.
In a folder that is linked to a site, `foliwake page check` checks the pages you sent last, not the files on your disk.

**For new data**, build the file again with the same command. If the file has a [pointer](#pointer), run
`foliwake asset add` again. Then `foliwake preview` and `foliwake publish`.
Commit the new pointer, or the built file if you keep it in Git.

To take the last change back, page and data together:

```sh
foliwake release rollback
```

### A large file: a pointer in Git {#pointer}

`preview` and `site create` send at most 512 KiB of Git history; above that, `preview` sends nothing.
So do not commit a large data file. Upload it to the site, and commit a small pointer in its place:

```sh
foliwake asset add content/data/airports.fwix
git add content/data/airports.fwix.ptr
git status --short    # add content/data/.gitignore too, if it is listed
```

`asset add` writes the pointer. It also adds the file itself to `content/data/.gitignore`, unless Git ignores it
already. The page goes on linking `./data/airports.fwix`.
After each new build, run the command again: `preview` stops with `CONTENT_POINTER_MISMATCH` while the pointer names
the earlier file.

A file that was committed once stays in the history, also after you delete it or run `git rm --cached`.
To take it out, you have to rewrite the history or start a new repository.

In a new clone, sign in and link the folder first. Then get the files:

```sh
foliwake login https://foliwake.example.org
foliwake site link airports
foliwake asset fetch --beside
```

### A file over 64 MiB {#large}

- The store of the server must take multipart uploads and never replace an existing file with one. Not every
  S3-compatible store can, and a local folder cannot. `preview` and `asset add` then stop with
  `FILE_STORE_NO_MULTIPART`.
- The upload waits while the server checks all of the file: seconds for 70 MB, minutes for gigabytes.
- `foliwake dev` shows the page, but answers `404` for the file. Develop with a smaller one.
- Above 100 MiB, raise the limit of the site first, here to 2 GiB:
  `foliwake site set files.limits.indexed.maxBytes 2147483648`.

The details are in the engine's guide to [data files](https://docs.foliwake.org/guide/writing-content#data-files).

## Limits

- **Public data only.** Publish nothing in a data file that must stay private. The rules of `access.yaml` close pages,
  not files: whoever has the address can read every record.
- **Parts are no protection.** An indexed file over 8 MiB is sent only in parts of at most 2 MiB, but anyone can copy
  the parts and put them together. GeoJSON, CSV, JSON and text files are always sent whole.
- **A rollback does not hide data.** An earlier file stays available while the site's history names it.
- **Lookups by key only.** An indexed file has no text search, no filter or order by another column, and no joins.
  For another kind of question, build another file from the same table.
- **Read only.** Code on a page cannot change a data file.
- **Sizes.** `index build` takes at most 64 KiB for each field it reads and for each row it writes, and 16 MiB for a raw
  CSV record or JSONL line. A record of the file, for example a group of rows, has at most 1 MiB, and a key at most
  8 parts and 1,024 bytes.
- **Input.** `index build` reads CSV and JSONL, also as `.gz`.
- **Columns that look personal** stop the build until you confirm them. This check reads names of columns, not values.

The engine's [list of limitations](https://docs.foliwake.org/reference/limitations) has the rest, with what is planned.
A plan is not a promise: build on what is there.

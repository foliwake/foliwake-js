---
id: home
path: /
title: Home
description: A Foliwake site created with create-foliwake (examples template).
authoring: blocks-v3
---

![Foliwake](./images/foliwake-logo.png)

# Your Foliwake site is running

Foliwake turns Markdown pages like this one into fast, plain HTML, and the blocks in `components/` give them their look and behaviour.

## Try this now

1. **Edit this page.** Open `content/index.md`, change a sentence and save: the browser reloads.
2. **See your blocks.** Open [the blocks page](/blocks) of this template, or [the block catalog](/_dev/blocks): every block with its examples.
3. **Make your own block.** Copy the folder `components/note/` to `components/callout/` and rename its files to `callout.json`, `callout.css` and `callout.example.md`, change `note` to `callout` in the CSS and the examples, then look for it in the catalog. `README.md` ("Add a block") explains each file.

:::note

### This is a block

The box around this text is the block `note`. Its fields are defined in `components/note/note.json` and its look in `components/note/note.css`.

:::

---

## Next steps

:::steps

- Change the look of every page in `styles/styles.css`.
- Write a page: a Markdown file in `content/` with `id`, `path` and `title` in its front matter, like this one.
- Commit and push: the GitHub workflows check every change (see `README.md`).

:::

---

## When you're ready

Check the code with `npx @foliwake/site-check`, push the repository to GitHub and connect it to your site in the Foliwake admin: every branch gets a preview. `README.md` has the rest.

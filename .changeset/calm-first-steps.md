---
'@foliwake/cli': patch
'create-foliwake': patch
---

The first steps ask less and end with one next step.

- `docker install` asks in a terminal for the e-mail address only, shows what it decided and asks once whether to
  change it. `--yes` skips that question. It ends with the command that fits the folder, for this server: `connect` in
  a project that is not connected. Addresses in the summary are shown without credentials and query.
- `create` and `connect` offer the servers that run in Docker on this computer by their names, and only servers that
  answer as Foliwake. Enter still takes your default server; a server of this computer is chosen in advance only when
  you have used none. Without any, `create` has chosen "Not now" in advance; it no longer suggests
  `http://localhost:8080`.
- `connect` and `site create` end with `foliwake preview` and a link to the guide for GitHub and CI keys. With a
  repository they still print its steps, with the values of the site; a server on localhost gets the link only,
  because GitHub cannot reach it. When a site has the folder's id already, `connect` no longer suggests to create it.
- In a terminal, printed commands start with `npx foliwake` when npx runs the tool (also `pnpm dlx`, `bunx` and
  `yarn dlx`) or it is a dependency of the present project. Logs and `--json` keep `foliwake`. `create-foliwake`
  names `npx foliwake` in its next steps.
- `docker remove`: a wrong name at the question about the data changes nothing (exit 130). Before, it removed the
  instance and kept the data.

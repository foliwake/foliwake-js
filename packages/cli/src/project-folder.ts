// A command run in a project folder (`foliwake.config.json`) without the engine on this computer. The file makes the
// folder a local project: unless something names a server (`--server`, the folder's link, FOLIWAKE_SERVER), a command
// for a site works on that project and never on a site of the server this computer happens to be signed in to. Only
// `page check` can do its work on a local project; it runs the engine in Docker (dev/project-check.ts). The others
// refuse, as the engine's own CLI does. Commands for the whole server (`site list`, `org list`) are not concerned.
import { lstatSync } from 'node:fs';
import path from 'node:path';

import { readConnection } from './remote/connection.js';
import { type Target, nameOrigin } from './remote/servers.js';
import { COMMAND } from './settings.js';
import { CLI_NAME } from './typed-command.js';

export const PROJECT_FILE = `${CLI_NAME}.config.json`;

/** Whether `cwd` has a project file. Anything that is there counts: a file that cannot be read is no "no project". */
export function hasProjectFile(cwd: string = process.cwd()): boolean {
  return lstatSync(path.join(cwd, PROJECT_FILE), { throwIfNoEntry: false }) !== undefined;
}

/** Whether a command for a site would leave the project in `cwd` for a server that nothing here names. */
export function isLocalProject(target: Target | null, cwd: string = process.cwd()): boolean {
  return (target === null || target.from === 'login') && hasProjectFile(cwd);
}

/** The refusal of a command that works on a site of a server only. */
export function notLinked(command: string, target: Target | null): string {
  const server = target ? ` ${target.origin}\` for your default server` : ' <address>`';
  return (
    `This folder is a project (${PROJECT_FILE}) that is not linked to a site, and \`${COMMAND} ${command}\` works ` +
    `on a site of a server. Link the folder with \`${COMMAND} connect\`, or name the server: \`--server${server}. ` +
    '--site alone is not enough: another server can have a site of the same name.'
  );
}

const NAMED_BY: Readonly<Record<Target['from'], string>> = {
  flag: '--server',
  connection: "this folder's link",
  environment: 'FOLIWAKE_SERVER',
  login: 'your default server',
};

/** `Server https://… (--server)`: where a command for the whole server goes, and what named it. */
export const serverLine = ({ origin, from }: Target): string => `Server ${origin} (${NAMED_BY[from]})`;

/** How a command came to its site: named, or the server has one only; the folder's link says it by itself. */
export type SiteFrom = '--site' | '--input' | 'the only one there' | null;

/** `Site docs (--site) on https://… (FOLIWAKE_SERVER)`: the site, the server, and what named them. */
export function siteLine(site: string, from: SiteFrom, target: Target): string {
  return `Site ${site}${from ? ` (${from})` : ''} on ${target.origin} (${NAMED_BY[target.from]})`;
}

/** On stderr, also with `--json` (where oclif's own logToStderr is silent): the answer on stdout stays as it is. */
export function announce(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** The site of a project command (`preview`, `publish`, `project unpublish`); without a link the command refuses. */
export function announceLinkedSite(cwd: string = process.cwd()): void {
  const connection = readConnection(cwd);
  const origin = connection && nameOrigin(connection.server);
  if (connection && origin) announce(siteLine(connection.site, null, { origin, from: 'connection' }));
}

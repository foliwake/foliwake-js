// What `foliwake preview` and `foliwake publish` say when the drafts folder has pictures that are not in the media
// catalog as they are here, or pictures are left where the project no longer looks for them. It never stops a command,
// breaks it or holds it up for longer than LIMIT_MS.
import type { DraftsFolder, ProjectDrafts } from './local-runtime.js';
import { listDrafts } from './media/draft-files.js';
import type { SignIn } from './media/ask-versions.js';
import { isInCatalog, judgeDrafts } from './media/draft-states.js';
import { DraftsUnknown, projectDrafts } from './media/project-drafts.js';
import { announce } from './project-folder.js';
import { readConnection } from './remote/connection.js';
import { serverOrigin } from './remote/servers.js';
import { tokenFor } from './remote/session.js';
import { COMMAND } from './settings.js';

const LIMIT_MS = 3_000;
const NAMES_SHOWN = 3;

async function linkedSignIn(root: string): Promise<SignIn> {
  const connection = readConnection(root);
  if (connection === null) throw new Error('The folder is not linked to a site.');
  const origin = serverOrigin(connection.server);
  return { origin, site: connection.site, token: tokenFor(origin) };
}

/** The drafts that are not in the catalog as they are here. */
async function openLine(root: string, folder: DraftsFolder): Promise<string | null> {
  const found = listDrafts(folder);
  if (found.length === 0) return null;
  const signal = AbortSignal.timeout(LIMIT_MS);
  const limited: typeof fetch = (input, init) => fetch(input, { ...init, signal });
  const { drafts } = await judgeDrafts(folder, found, { whom: () => linkedSignIn(root), fetch: limited });
  const open = drafts.filter((draft) => !isInCatalog(draft));
  if (open.length === 0) return null;
  const names = open.slice(0, NAMES_SHOWN).map(({ name, file }) => name ?? file);
  const more = open.length > NAMES_SHOWN ? ` and ${open.length - NAMES_SHOWN} more` : '';
  return (
    `Note: ${open.length} draft picture(s) not in the media catalog as here, or not verified: ` +
    `${names.join(', ')}${more}. See \`${COMMAND} asset drafts\`.`
  );
}

/** Pictures at the usual place of a project that names another folder. */
function leftLine({ drafts, former }: ProjectDrafts): string | null {
  const count = former === null ? 0 : listDrafts(former).length;
  if (former === null || count === 0) return null;
  return `Note: ${count} draft picture(s) left in ${former.shown}, not looked at: the project uses ${drafts.shown} now.`;
}

async function noticesOf(root: string): Promise<(string | null)[]> {
  try {
    const project = await projectDrafts({ config: undefined, site: readConnection(root)?.site });
    return [await openLine(root, project.drafts), leftLine(project)];
  } catch (error) {
    if (error instanceof DraftsUnknown) return [`Note: draft pictures were not looked at. ${error.message}`];
    throw error;
  }
}

/** Says the notices on stderr, if there are any, for the project in this folder. */
export async function noticeDrafts(): Promise<void> {
  const notices = await noticesOf(process.cwd()).catch(() => []); // the command it goes with has its own work to do
  for (const notice of notices) if (notice !== null) announce(notice);
}

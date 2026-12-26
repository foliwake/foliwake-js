// The one line that `foliwake preview` and `foliwake publish` say when the drafts folder has pictures that are not in
// the media catalog as they are here. It never stops a command, breaks it or holds it up for longer than LIMIT_MS.
import { listDrafts } from './media/draft-files.js';
import type { SignIn } from './media/ask-versions.js';
import { isInCatalog, judgeDrafts } from './media/draft-states.js';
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

async function noticeOf(root: string): Promise<string | null> {
  const found = listDrafts(root);
  if (found.length === 0) return null;
  const signal = AbortSignal.timeout(LIMIT_MS);
  const limited: typeof fetch = (input, init) => fetch(input, { ...init, signal });
  const { drafts } = await judgeDrafts(root, found, { whom: () => linkedSignIn(root), fetch: limited });
  const open = drafts.filter((draft) => !isInCatalog(draft));
  if (open.length === 0) return null;
  const names = open.slice(0, NAMES_SHOWN).map(({ name, file }) => name ?? file);
  const more = open.length > NAMES_SHOWN ? ` and ${open.length - NAMES_SHOWN} more` : '';
  return (
    `Note: ${open.length} draft picture(s) not in the media catalog as here, or not verified: ` +
    `${names.join(', ')}${more}. See \`${COMMAND} asset drafts\`.`
  );
}

/** Says the notice on stderr, if there is one to say, for the project in `root`. */
export async function noticeDrafts(root: string = process.cwd()): Promise<void> {
  const notice = await noticeOf(root).catch(() => null); // the command it goes with has its own work to do
  if (notice !== null) announce(notice);
}

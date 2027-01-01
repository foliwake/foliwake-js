// Which servers `create` and `connect` offer in a terminal, and which one Enter takes: the server used before, as the
// other commands do. A server that runs in Docker on this computer is listed by its name after it, and is chosen in
// advance only when no server was used before: Enter must not send a team's project to it by surprise. Each server is
// asked first whether it is there; one that does not answer is not offered, and no other is chosen in its place.
import type { KnownServer } from './connect.js';
import { type LocalServer, localServers } from './docker/local-servers.js';
import type { ServerEntry } from './lib/prompts.js';

const ANSWER_MS = 2000;

/** Whether anything answers there; what it says does not matter. */
async function isThere(origin: string): Promise<boolean> {
  try {
    const signal = AbortSignal.timeout(ANSWER_MS);
    const response = await fetch(`${origin}/api/version`, { redirect: 'manual', signal });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** The server used before: `known` has the last used one first; Foliwake Cloud may be there without having been used. */
const usedBefore = (known: readonly KnownServer[]): KnownServer | undefined =>
  known.find(({ signedIn, title }) => signedIn || title === undefined);

/** The server used before, those of this computer by their names, then the others; each once. */
function listed(known: readonly KnownServer[], local: readonly LocalServer[]): ServerEntry[] {
  const unknown = { signedIn: false, account: null, lastUsed: false };
  const usual = usedBefore(known);
  const origins = [usual, ...local, ...known].flatMap((entry) => (entry ? [entry.origin] : []));
  return [...new Set(origins)].map((origin) => {
    const entry = known.find((each) => each.origin === origin) ?? { origin, ...unknown };
    const own = local.find((each) => each.origin === origin);
    return own ? { ...entry, title: `${own.name} on this computer (${origin})` } : entry;
  });
}

export interface ServerOffer {
  servers: ServerEntry[];
  /** The one that Enter takes; null: none of them. */
  chosen: string | null;
  /** Servers this computer is signed in to that do not answer now. */
  silent: string[];
}

export async function serverOffer(
  known: readonly KnownServer[],
  findLocal: () => Promise<LocalServer[]> = localServers,
): Promise<ServerOffer> {
  const local = await findLocal();
  const all = listed(known, local);
  const present = await Promise.all(all.map(({ origin }) => isThere(origin)));
  const servers = all.filter((_, index) => present[index]);
  const usual = usedBefore(known);
  const candidates = usual ? [usual] : local;
  return {
    servers,
    chosen: servers.find(({ origin }) => candidates.some((each) => each.origin === origin))?.origin ?? null,
    silent: all.filter(({ signedIn }, index) => signedIn && !present[index]).map(({ origin }) => origin),
  };
}

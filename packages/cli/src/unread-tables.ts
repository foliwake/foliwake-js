// The server reads the tables of a source as the live code names them. A table that only new code names is therefore
// not in the snapshot of a push, and the release of that code can go live without it. `preview` says so beforehand.
import type { SiteStatus } from './core-types.js';
import { type CodeTables, codeTables } from './project-files.js';
import { COMMAND } from './settings.js';

/** The commit of the live code, as far as the status tells it: a publication of pages alone does not record it. */
function liveCommit({ live, operations }: SiteStatus): string | null {
  const known = operations.find((each) => each.code_release === live?.code_release && each.source_revision);
  const revision = live?.source_revision ?? known?.source_revision;
  return revision?.replace(/^git:/, '') ?? null;
}

interface NewCodeCommit {
  cwd: string;
  sourceId: string;
  commit: string;
  /** The preview reports redirects: the live code names tables of them, or live has some. */
  hasRedirects: boolean;
}

/**
 * The tables of content/ that the new code of `commit` names and the live code does not. When this clone cannot tell
 * what the live code names, only redirect tables are answered, and only when the preview reports no redirects.
 */
export async function unreadTables(status: SiteStatus, newCode: NewCodeCommit): Promise<CodeTables> {
  const { cwd, sourceId, commit, hasRedirects } = newCode;
  const named = await codeTables(cwd, sourceId, commit);
  const earlier = liveCommit(status);
  // The commit of another clone may be missing here.
  const live = earlier && (await codeTables(cwd, sourceId, earlier).catch(() => null));
  if (!live) return { collections: [], redirects: hasRedirects ? [] : named.redirects };
  return {
    collections: named.collections.filter((table) => !live.collections.includes(table)),
    redirects: named.redirects.filter((table) => !live.redirects.includes(table)),
  };
}

/** What to do about these tables, in one sentence; null: there are none. */
export function unreadTablesLine({ collections, redirects }: CodeTables): string | null {
  const tables = [...new Set([...collections, ...redirects])].sort();
  if (tables.length === 0) return null;
  const commands = [
    'preview',
    ...(collections.length > 0 ? ['publish'] : []),
    ...(redirects.length > 0 ? ['publish --redirects'] : []),
  ].map((words) => `\`${COMMAND} ${words}\``);
  const last = commands.pop();
  return (
    `${tables.join(', ')} may not go live with the new site code: the server reads the tables that the live code ` +
    `names. If anything is missing after you publish that code, run ${commands.join(', ')} and ${last} once more.`
  );
}

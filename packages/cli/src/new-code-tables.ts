// The tables of new site code in `foliwake preview`. A server reads the tables of a source (a redirect table, the
// table of a collection) as its live code names them. The first commit that names a table is not live yet, so the
// snapshot of the push holds none of its tables, and the release of that code would go live without them: the
// redirects on the first day of a site, for one. The server reads a source again for code it has prepared
// (`sources.sync` with `validationCode`, as `source sync --code` does); the preview is then built once more on what
// it read, and `publish` releases that.
import type { CoreCaller, Operation } from './core-types.js';
import type { ConnectIO } from './connect.js';
import type { NewCode } from './publish-code.js';
import { COMMAND } from './settings.js';

/** The tables that the sent commit names in one source, and the new code the server prepared from it. */
export interface CodeTables {
  site: string;
  source: string;
  /** Their paths in content/. */
  tables: readonly string[];
  newCode: Pick<NewCode, 'code' | 'inputs'>;
}

/** `read`: the server selected what it read, and the preview is not built from it yet. */
export type TablesRead = { state: 'read' } | { state: 'kept' } | { state: 'failed'; reason: string };

type Wait = (core: CoreCaller, operation: Operation) => Promise<Operation>;

const reasonOf = (error: unknown): string => {
  const coreError = (error as { coreError?: { code: string; message: string } } | null)?.coreError;
  if (coreError) return `${coreError.code}: ${coreError.message}`;
  return error instanceof Error ? error.message : String(error);
};

const endOf = (operation: Operation): string =>
  operation.error ? `${operation.error.code}: ${operation.error.message}` : operation.state;

async function selectedSnapshot(core: CoreCaller, { site, source }: CodeTables): Promise<string | null> {
  const { sources } = await core.sources.list({ site });
  return sources.find((candidate) => candidate.id === source)?.selected?.snapshot ?? null;
}

/**
 * Has the server read the source for the new code. Nothing is thrown: the preview that exists stays as it is when
 * this does not succeed, and the caller says so.
 */
export async function readTablesForCode(core: CoreCaller, wanted: CodeTables, wait: Wait): Promise<TablesRead> {
  const { site, source, newCode } = wanted;
  try {
    const asked = await core.sources.sync({ site, target: { source }, validationCode: newCode.code });
    const synced = await wait(core, asked);
    if (synced.state !== 'succeeded') return { state: 'failed', reason: endOf(synced) };
    const built = newCode.inputs?.[source]?.snapshot ?? null;
    return { state: (await selectedSnapshot(core, wanted)) === built ? 'kept' : 'read' };
  } catch (error) {
    return { state: 'failed', reason: reasonOf(error) };
  }
}

const named = (tables: readonly string[]): string => tables.join(', ');

/** Said before the server reads again. */
export const readingLine = (tables: readonly string[]): string =>
  `Reading ${named(tables)} for the new site code, which names ${tables.length === 1 ? 'it' : 'them'}…`;

/** Said when the tables were not read: what that means for the release, and what to do. */
export const unreadLine = (tables: readonly string[], reason: string): string =>
  `The server did not read ${named(tables)} for the new site code (${reason}). A release of this preview would go ` +
  `live without ${tables.length === 1 ? 'that table' : 'those tables'}: run \`${COMMAND} preview\` again first.`;

/** Said under a preview whose result has no redirects, when only the new code names a table of them. */
export const redirectsWaitLine = (tables: readonly string[]): string =>
  `Redirects: the new site code reads ${named(tables)}, and the live code names no table. A preview shows no ` +
  `redirects of code that is not live; \`${COMMAND} publish\` names them before it releases the code.`;

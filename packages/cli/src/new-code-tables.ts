// The push reads tables declared by live code. A preview prepares the local commit, so the source can then
// be synced against its table declarations. Rebuild only when the sync returns a different snapshot.
import type { CoreCaller, Operation, SiteStatus, SyncResultCore } from './core-types.js';
import { ConnectRefused } from './connect-choices.js';
import { COMMAND } from './settings.js';

type TablesRead = { snapshot: string } | { reason: string };
type Wait = (core: CoreCaller, operation: Operation) => Promise<Operation>;

const reasonOf = (error: unknown): string => {
  const coreError = (error as { coreError?: { code: string; message: string } } | null)?.coreError;
  if (coreError) return `${coreError.code}: ${coreError.message}`;
  return error instanceof Error ? error.message : String(error);
};

const endOf = (operation: Operation): string =>
  operation.error ? `${operation.error.code}: ${operation.error.message}` : operation.state;

const changed = (what: string) => new ConnectRefused(`${what}. Run \`${COMMAND} preview\` again before publishing.`);

const resultFor = (operation: Operation, source: string) =>
  (operation.result as SyncResultCore | undefined)?.results?.find((item) => item.source === source);

/** The snapshot made by this operation. Its selection may already have been superseded. */
export function syncedSnapshot(operation: Operation, source: string) {
  const result = resultFor(operation, source);
  if (!result?.accepted || !result.snapshot) throw changed(`The sync did not identify a snapshot for ${source}`);
  if (result.selected?.snapshot !== result.snapshot) throw changed(`The selected snapshot of ${source} changed`);
  return { snapshot: result.snapshot, attempt: result.attempt };
}

/** Without a table sync, compare the snapshots when reported. Rereading identical pages can advance the sequence. */
export function checkPlainPreview(status: SiteStatus, release: string, source: string, push: Operation): void {
  const snapshot = resultFor(push, source)?.snapshot;
  if (snapshot && status.previewVersion?.inputs?.[source]?.snapshot) checkPreview(status, release, source, snapshot);
}

/** The server checks the previous release on write. Only the resulting version tells which inputs it took. */
export function checkPreview(status: SiteStatus, release: string, source: string, snapshot: string): void {
  const version = status.previewVersion;
  if (status.preview?.site_release !== release || version?.site_release !== release) {
    throw changed('The preview changed during the build');
  }
  if (version.inputs?.[source]?.snapshot !== snapshot) {
    throw changed(`The preview does not use the snapshot of ${source} from this sync`);
  }
}

interface TableSync {
  site: string;
  source: string;
  code: string;
  pushed: number | null;
}

/** A failed request leaves the first preview available. A known conflict must stop the command. */
export async function readTablesForCode(
  core: CoreCaller,
  { site, source, code, pushed }: TableSync,
  wait: Wait,
): Promise<TablesRead> {
  try {
    const asked = await core.sources.sync({ site, target: { source }, validationCode: code });
    const synced = await wait(core, asked);
    if (synced.state !== 'succeeded') return { reason: endOf(synced) };
    const { snapshot, attempt } = syncedSnapshot(synced, source);
    // The sync reads the latest push. Its own snapshot and selection can agree even if someone else pushed.
    if (pushed == null || attempt == null) throw changed(`The server did not report a sync attempt for ${source}`);
    if (attempt !== pushed + 1) throw changed(`The source ${source} changed before the sync for the new code`);
    const { sources } = await core.sources.list({ site });
    const current = sources.find((candidate) => candidate.id === source);
    if (current?.selected?.snapshot !== snapshot) throw changed(`The selected snapshot of ${source} changed`);
    return { snapshot };
  } catch (error) {
    if (error instanceof ConnectRefused) throw error;
    return { reason: reasonOf(error) };
  }
}

const named = (tables: readonly string[]): string => tables.join(', ');

/** Said before the server reads again. */
export const readingLine = (tables: readonly string[]): string =>
  `Reading ${named(tables)} for the new site code, which names ${tables.length === 1 ? 'it' : 'them'}…`;

export const unreadLine = (tables: readonly string[], reason: string): string =>
  `Could not verify ${named(tables)} for the new site code (${reason}). ` +
  `Run \`${COMMAND} preview\` again before publishing.`;

/** Said under a preview whose result has no redirects, when only the new code names a table of them. */
export const redirectsWaitLine = (tables: readonly string[]): string =>
  `Redirects: the new site code reads ${named(tables)}, and the live code names no table. A preview shows no ` +
  `redirects of code that is not live; \`${COMMAND} publish\` names them before it releases the code.`;

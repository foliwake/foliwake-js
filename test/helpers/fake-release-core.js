// A fake core over one site that keeps releases as the engine does (fake-release-site.js): the procedures `publish`
// calls, every call recorded, with the failures, lost answers and other authors a test asks for.
import { ReleaseSite } from './fake-release-site.js';

export { COMMIT, FIRST_LIVE, NEW_CODE, OLD_CODE, REVIEWED } from './fake-release-site.js';
export const SITE = 'my-site';

const ALL_ACTIONS = { 'code.prepare': true, 'code.release': true, 'publish.live': true };

const refusal = (code, message, category = 'conflict') =>
  Object.assign(new Error(message), { coreError: { code, message, category, retryable: false } });

/** What the CLI gets when a proxy or the network drops the answer of a call the server goes on with. */
const lostAnswer = () => refusal('SERVER_UNREACHABLE', 'The server did not answer.', 'unavailable');

/** What a long operation answers when it is accepted: its work goes on, and nothing tells yet how it ends. */
const asAccepted = ({ id, kind }) => ({ id, kind, site: SITE, state: 'running', delivery: { state: 'pending' } });

/** A long operation that has ended, as `operations.wait` answers it. */
const asFinished = ({ id, kind, result, error }) => ({
  id,
  kind,
  site: SITE,
  state: error ? 'failed' : 'succeeded',
  result: result ?? {},
  error,
  delivery: { state: 'done' },
});

/** A migration's answer (`OperationResult`). */
const asResult = ({ id, result, error, code }) => ({
  operationId: id,
  state: error ? 'failed' : 'done',
  code: error?.code ?? null,
  message: error?.message ?? null,
  siteRelease: result?.siteRelease ?? null,
  generation: result?.generation ?? null,
  codeRelease: code,
  diagnostics: [],
  warnings: [],
  delivery: { state: 'done', reason: null },
});

/** Runs the writes: the call recorded, the hooks around it, and the work unless it fails. */
function writer(site, { fail = {}, failMessage, lose = [], hooks = {}, after = {} }) {
  const calls = [];
  const rows = [];
  const write = (name, input, { kind, code, work, refused = null }) => {
    calls.push({ name, input });
    hooks[name]?.(site);
    if (fail[name] === 'ROLE_FORBIDS') throw refusal('ROLE_FORBIDS', 'The role does not allow this.', 'forbidden');
    const failure = fail[name] ?? refused?.() ?? null;
    const error = failure && { code: failure, message: failMessage ?? `${name} failed` };
    const row = { id: `op_${rows.length + 1}`, kind, code, error, result: error ? null : work() };
    rows.push(row);
    after[name]?.(site);
    if (lose.includes(name)) throw lostAnswer();
    return row;
  };
  return { calls, rows, write };
}

/** The detail of an answer, whole in one part; `redirects` only when there are any, as the engine leaves it out. */
function wholeDetail({ pages, ...more }) {
  const known = { warnings: [], complete: true, partsKnown: true, addressesGone: [], names: null };
  return { ...known, total: pages.length, pages, cursor: null, ...more };
}

function channelsOf(site, write, detailOf) {
  const requirePreview = (id) => {
    if (id !== site.preview.id) throw refusal('PREVIEW_CHANGED', 'The preview changed.');
  };
  const changes = async ({ preview, select, detail }) => {
    requirePreview(preview);
    const gone = Object.keys(site.live.pages).filter((id) => site.preview.content[id] === undefined);
    const answer = { preview, live: site.live.id, pages: site.changes(false) };
    if (detail && detailOf) answer.detail = wholeDetail(detailOf(site));
    const onlyLive = gone.map((id) => ({ id, path: `/${id}` }));
    if (!select) return { ...answer, onlyLive };
    const selected = site.changes(site.waits).map((page) => ({ ...page, status: page.change }));
    return { ...answer, onlyLive, selected };
  };
  const preview = async (input) => {
    const build = { kind: 'preview', code: site.live.code, work: () => site.buildPreview() };
    return asAccepted(write('channels.preview', input, build));
  };
  const publish = async (input) => {
    requirePreview(input.expect.preview);
    const chosen = Object.fromEntries(input.pages.map((id) => [id, site.preview.content[id]]));
    const work = () => site.goLive(site.live.code, { ...site.live.pages, ...chosen });
    return asAccepted(write('channels.publish', input, { kind: 'publish', code: site.live.code, work }));
  };
  const unpublish = async (input) => {
    if (input.expect.live !== site.live.id) throw refusal('PUBLISH_SUPERSEDED', 'Live changed.');
    const left = Object.entries(site.live.pages).filter(([id]) => !input.pages.includes(id));
    const work = () => site.goLive(site.live.code, Object.fromEntries(left), 'unpublish');
    return asAccepted(write('channels.unpublish', input, { kind: 'unpublish', code: site.live.code, work }));
  };
  return { changes, preview, publish, unpublish };
}

function migrationOf(site, write, redirects) {
  const prepare = async (input) => {
    const work = () => site.prepareMigration(input);
    return asResult(write('migration.prepare', input, { kind: 'preview', code: input.code, work }));
  };
  const commit = async (input) => {
    if (input.expect.preview !== site.preview.id) throw refusal('PUBLISH_PREVIEW_CHANGED', 'The preview changed.');
    const work = () => site.commitMigration();
    const refused = () => (site.losesLiveChanges() ? 'PUBLISH_SUPERSEDED' : null);
    const step = { kind: 'site_migration', code: input.expect.code, work, refused };
    const result = asResult(write('migration.commit', input, step));
    return redirects === undefined ? result : { ...result, redirects };
  };
  return { prepare, commit };
}

function codeOf(site, write) {
  const release = async (input) => {
    const work = () => site.goLive(input.code, site.live.pages, 'code_release');
    return asAccepted(write('code.release', input, { kind: 'code_release', code: input.code, work }));
  };
  return { release };
}

/**
 * - `live`, `sources`: page ID → text.
 * - `fail`: procedure → the error code it ends with; `failMessage`: its message.
 * - `lose`: procedures whose answer is lost after the server did the work; `operations.wait` too.
 * - `hooks`, `after`: procedure → called with the site before and after its work.
 * - `recompiles: false`: new code changes no page, as a new style does.
 * - `detailOf`: called with the site for the detail of its preview ({ pages, redirects }); without it the server is
 *   older than such answers.
 * - `redirectReport`: what the commit says became of the redirect table.
 * - `previewPages`: the preview was built for these pages only. `newCode: false`: it is on the live code.
 */
export function fakeReleaseCore(options) {
  const site = new ReleaseSite(options);
  const { calls, rows, write } = writer(site, options);
  const wait = async ({ id }) => {
    if (options.lose?.includes('operations.wait')) throw lostAnswer();
    return asFinished(rows.find((row) => row.id === id));
  };
  const core = {
    channels: channelsOf(site, write, options.detailOf),
    code: codeOf(site, write),
    migration: migrationOf(site, write, options.redirectReport),
    sites: {
      access: async () => ({ site: SITE, actions: options.actions ?? ALL_ACTIONS }),
      status: async () => site.status(rows),
    },
    sources: { list: async () => ({ sources: [{ id: 'content', selected: { snapshot: site.snapshot } }] }) },
    operations: { wait },
  };
  return {
    core,
    site,
    writes: () => calls.map((call) => call.name),
    inputOf: (name) => calls.find((call) => call.name === name)?.input,
    firstResult: () => rows[0].result,
  };
}

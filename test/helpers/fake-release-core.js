// A fake core of one site that keeps releases as the engine does: live is a chain of releases (code and pages),
// the preview is built from the sources, `migration.prepare` rebuilds every live page on new code as the preview,
// and `migration.commit` makes that pair live in one release. `rollback` is one step back. A page is its text;
// `rendered` differs from it by the code, as pages with blocks do.
export const SITE = 'my-site';
export const OLD_CODE = `cd_${'a'.repeat(64)}`;
export const NEW_CODE = `cd_${'b'.repeat(64)}`;
export const COMMIT = 'c'.repeat(40);

const sr = (number) => `sr_${String(number).padStart(32, '0')}`;
export const FIRST_LIVE = sr(1);
export const REVIEWED = sr(2);

const refusal = (code, message, category = 'conflict') =>
  Object.assign(new Error(message), { coreError: { code, message, category, retryable: false } });

/** What the CLI gets when a proxy or the network drops the answer of a call the server goes on with. */
const lostAnswer = () => refusal('SERVER_UNREACHABLE', 'The server did not answer.', 'unavailable');

const inputsOf = (snapshot) => ({
  content: { snapshot, sequence: 1, revision: null, selected_at: '2026-12-03T00:00:00Z' },
});

const ALL_ACTIONS = { 'code.prepare': true, 'code.release': true, 'publish.live': true };

/**
 * `live` and `sources`: page ID → text. `fail`: procedure → the error code it ends with. `lose`: procedures whose
 * answer is lost after the server did the work. `hooks`: procedure → called before it runs, to change the site.
 * `recompiles: false`: new code changes no page, as a new style does.
 * `previewPages`: the preview was built for these pages only. `newCode: false`: the preview is on the live code.
 * `failMessage`: the message of a failure.
 */
export function fakeReleaseCore(options) {
  const { live, sources, fail = {}, lose = [], hooks = {}, actions = ALL_ACTIONS, previewPages = null } = options;
  const calls = [];
  const state = { next: 3, snapshot: 'ss_1', sources: { ...sources }, operations: [], chain: [], preview: null };
  const newId = () => sr(state.next++);
  state.chain.push({ id: FIRST_LIVE, parent: null, code: OLD_CODE, pages: { ...live } });

  const liveNow = () => state.chain.at(-1);
  const goLive = (code, pages, kind = 'content_publish') => {
    const release = { id: newId(), parent: liveNow().id, code, kind, pages: { ...pages } };
    state.chain.push(release);
    return { siteRelease: release.id, generation: state.chain.length };
  };
  const setPreview = (fields) => {
    state.preview = { inputs: inputsOf(state.snapshot), pages: null, ...fields };
    return { siteRelease: state.preview.id, generation: 1 };
  };
  const previewed = previewPages ?? Object.keys(sources);
  setPreview({
    id: REVIEWED,
    code: OLD_CODE,
    preparedFor: options.newCode === false ? undefined : NEW_CODE,
    pages: previewPages,
    content: { ...live, ...Object.fromEntries(previewed.map((page) => [page, sources[page]])) },
  });

  const operation = (kind, code, result, error = null) => {
    const row = {
      operation_id: `op_${state.operations.length + 1}`,
      kind,
      state: error ? 'failed' : 'done',
      message: error?.message ?? null,
      error,
      code_release: code,
      site_release: result?.siteRelease ?? null,
      generation: result?.generation ?? null,
    };
    state.operations.push(row);
    return row;
  };
  /** A long operation's answer (`operations.get`) and a migration's (`OperationResult`). */
  const asOperation = (row) => ({
    id: row.operation_id,
    kind: row.kind,
    site: SITE,
    state: row.state === 'done' ? 'succeeded' : 'failed',
    result: { siteRelease: row.site_release, generation: row.generation },
    error: row.error,
    delivery: { state: 'done' },
  });
  const asResult = (row) => ({
    operationId: row.operation_id,
    state: row.state,
    code: row.error?.code ?? null,
    message: row.message,
    siteRelease: row.site_release,
    generation: row.generation,
    codeRelease: row.code_release,
    diagnostics: [],
    warnings: [],
    delivery: { state: 'done', reason: null },
  });

  /** Records the call, runs its hook, and does the work unless a test makes it fail. */
  const run = (name, input, kind, code, work) => {
    calls.push({ name, input });
    hooks[name]?.(state, { goLive, setPreview, newId });
    if (fail[name] === 'ROLE_FORBIDS') throw refusal('ROLE_FORBIDS', 'The role does not allow this.', 'forbidden');
    const message = options.failMessage ?? `${name} failed`;
    const superseded = name === 'migration.commit' && losesLiveChanges();
    const failure = fail[name] ?? (superseded ? 'PUBLISH_SUPERSEDED' : null);
    const failed = failure ? { code: failure, message } : null;
    const row = operation(kind, code, failed ? null : work(), failed);
    if (lose.includes(name)) throw lostAnswer();
    return row;
  };
  /**
   * The engine's rule for a live that moved since the preparation: only publications of pages may have come between,
   * and the preview must hold each page they changed as live has it now.
   */
  const losesLiveChanges = () => {
    const base = state.chain.findIndex((release) => release.id === state.preview.base);
    const since = state.chain.slice(base + 1);
    if (since.some((release) => release.kind !== 'content_publish')) return true;
    const { pages } = liveNow();
    const changed = Object.keys(pages).filter((id) => pages[id] !== state.chain[base].pages[id]);
    return changed.some((id) => state.preview.content[id] !== pages[id]);
  };
  const isWaiting = () => state.preview.migration === true && state.preview.code !== liveNow().code;
  const changesOf = (byText) => {
    const { content, code, preparedFor } = state.preview;
    const recompiled = options.recompiles !== false && !byText && (preparedFor ?? code) !== liveNow().code;
    const pages = liveNow().pages;
    return Object.keys(content)
      .filter((id) => pages[id] !== content[id] || recompiled)
      .map((id) => ({ id, path: `/${id}`, change: pages[id] === undefined ? 'new' : 'changed' }));
  };
  const requirePreview = (id) => {
    if (id !== state.preview.id) throw refusal('PREVIEW_CHANGED', 'The preview changed.');
  };

  const core = {
    channels: {
      changes: async ({ preview, select }) => {
        requirePreview(preview);
        const onlyLive = Object.keys(liveNow().pages).filter((id) => state.preview.content[id] === undefined);
        return {
          preview,
          live: liveNow().id,
          pages: changesOf(false),
          onlyLive: onlyLive.map((id) => ({ id, path: `/${id}` })),
          ...(select ? { selected: changesOf(isWaiting()).map((page) => ({ ...page, status: page.change })) } : {}),
        };
      },
      preview: async (input) => {
        const build = () => setPreview({ id: newId(), code: liveNow().code, content: { ...state.sources } });
        return asOperation(run('channels.preview', input, 'preview', liveNow().code, build));
      },
      publish: async (input) => {
        requirePreview(input.expect.preview);
        const chosen = Object.fromEntries(input.pages.map((id) => [id, state.preview.content[id]]));
        const publish = () => goLive(liveNow().code, { ...liveNow().pages, ...chosen });
        return asOperation(run('channels.publish', input, 'content_publish', liveNow().code, publish));
      },
    },
    code: {
      release: async (input) => {
        const release = () => goLive(input.code, liveNow().pages, 'code_release');
        return asOperation(run('code.release', input, 'code_release', input.code, release));
      },
    },
    migration: {
      prepare: async (input) => {
        const prepare = () => {
          const ids = [...Object.keys(liveNow().pages), ...(input.add ?? [])];
          const removed = input.remove ?? [];
          const kept = ids.filter((id) => !removed.includes(id));
          const content = Object.fromEntries(kept.map((id) => [id, state.sources[id]]));
          return setPreview({ id: newId(), code: input.code, migration: true, content, base: liveNow().id });
        };
        return asResult(run('migration.prepare', input, 'preview', input.code, prepare));
      },
      commit: async (input) => {
        requirePreview(input.expect.preview);
        const commit = () => goLive(state.preview.code, state.preview.content, 'site_migration');
        return asResult(run('migration.commit', input, 'site_migration', input.expect.code, commit));
      },
    },
    sites: {
      access: async () => ({ site: SITE, actions }),
      status: async () => ({
        live: { site_release: liveNow().id, code_release: liveNow().code, generation: state.chain.length },
        preview: { site_release: state.preview.id },
        previewVersion: {
          site_release: state.preview.id,
          pages: state.preview.pages,
          inputs: state.preview.inputs,
          code_release: state.preview.code,
          live_code_release: liveNow().code,
          ...(state.preview.preparedFor ? { prepared_for_code: state.preview.preparedFor } : {}),
          ...(state.preview.migration ? { preview_update: 'migration', source_revision: `git:${COMMIT}` } : {}),
        },
        operations: [...state.operations],
      }),
    },
    sources: { list: async () => ({ sources: [{ id: 'content', selected: { snapshot: state.snapshot } }] }) },
    operations: { wait: async ({ id }) => asOperation(state.operations.find((row) => row.operation_id === id)) },
  };
  return {
    core,
    state,
    live: liveNow,
    /** One step back, as `release rollback`: the release live before the current one. */
    rollback: () => {
      const before = state.chain.find((release) => release.id === liveNow().parent);
      return goLive(before.code, before.pages);
    },
    /** Another author's publication of pages. */
    publishPages: (pages) => goLive(liveNow().code, pages),
    writes: () => calls.map((call) => call.name),
    inputOf: (name) => calls.find((call) => call.name === name)?.input,
    inputsOf: (name) => calls.filter((call) => call.name === name).map((call) => call.input),
  };
}

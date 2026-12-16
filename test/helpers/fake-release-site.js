// The state of one site as the engine keeps it: live as a chain of releases (code and pages), the preview, and the
// sources. A page is its text. Used by fake-release-core.js, which answers core's procedures from it.
export const OLD_CODE = `cd_${'a'.repeat(64)}`;
export const NEW_CODE = `cd_${'b'.repeat(64)}`;
export const COMMIT = 'c'.repeat(40);

const sr = (number) => `sr_${String(number).padStart(32, '0')}`;
export const FIRST_LIVE = sr(1);
export const REVIEWED = sr(2);

const inputsOf = (snapshot) => ({
  content: { snapshot, sequence: 1, revision: null, selected_at: '2026-12-03T00:00:00Z' },
});

export class ReleaseSite {
  chain = [];
  preview = null;
  snapshot = 'ss_1';
  #next = 3;

  constructor({ live, sources, recompiles = true, newCode = true, previewPages = null }) {
    this.sources = { ...sources };
    this.recompiles = recompiles;
    this.chain.push({ id: FIRST_LIVE, parent: null, code: OLD_CODE, pages: { ...live } });
    const previewed = previewPages ?? Object.keys(sources);
    const content = { ...live, ...Object.fromEntries(previewed.map((page) => [page, sources[page]])) };
    const preparedFor = newCode ? NEW_CODE : undefined;
    this.setPreview({ id: REVIEWED, code: OLD_CODE, preparedFor, pages: previewPages, content });
  }

  get live() {
    return this.chain.at(-1);
  }

  goLive(code, pages, kind = 'content_publish') {
    this.chain.push({ id: sr(this.#next++), parent: this.live.id, code, kind, pages: { ...pages } });
    return { siteRelease: this.live.id, generation: this.chain.length };
  }

  /** One step back, as `release rollback`: the release live before the current one. */
  rollback() {
    const before = this.chain.find((release) => release.id === this.live.parent);
    return this.goLive(before.code, before.pages);
  }

  setPreview(fields) {
    const id = fields.id ?? sr(this.#next++);
    this.preview = { inputs: inputsOf(this.snapshot), pages: null, ...fields, id };
    return { siteRelease: id, generation: 1 };
  }

  /** `channels.preview`: the sources on the live code. */
  buildPreview() {
    return this.setPreview({ code: this.live.code, content: { ...this.sources } });
  }

  /** `migration.prepare`: every live page and `add`, from the sources on `code`. */
  prepareMigration({ code, add = [], remove = [] }) {
    const ids = [...Object.keys(this.live.pages), ...add].filter((id) => !remove.includes(id));
    const content = Object.fromEntries(ids.map((id) => [id, this.sources[id]]));
    return this.setPreview({ code, migration: true, content, base: this.live.id });
  }

  /** `migration.commit`: the prepared pair. */
  commitMigration() {
    return this.goLive(this.preview.code, this.preview.content, 'site_migration');
  }

  /**
   * The engine's rule for a live that moved since the preparation: only publications of pages may have come between,
   * and the preview must hold each page they changed as live has it now.
   */
  losesLiveChanges() {
    const base = this.chain.findIndex((release) => release.id === this.preview.base);
    if (this.chain.slice(base + 1).some((release) => release.kind !== 'content_publish')) return true;
    const { pages } = this.live;
    const changed = Object.keys(pages).filter((id) => pages[id] !== this.chain[base].pages[id]);
    return changed.some((id) => this.preview.content[id] !== pages[id]);
  }

  /** The pages that differ from live; `byText`: not those that only the code renders otherwise, as blocks do. */
  changes(byText) {
    const { content, code, preparedFor } = this.preview;
    const { pages, code: liveCode } = this.live;
    const recompiled = this.recompiles && !byText && (preparedFor ?? code) !== liveCode;
    return Object.keys(content)
      .filter((id) => pages[id] !== content[id] || recompiled)
      .map((id) => ({ id, path: `/${id}`, change: pages[id] === undefined ? 'new' : 'changed' }));
  }

  /** New code that a migration prepared waits in the preview. */
  get waits() {
    return this.preview.migration === true && this.preview.code !== this.live.code;
  }

  /** `sites.status`, as far as the CLI reads it. */
  status(operations) {
    const { live, preview } = this;
    return {
      live: { site_release: live.id, code_release: live.code, generation: this.chain.length },
      preview: { site_release: preview.id },
      previewVersion: {
        site_release: preview.id,
        pages: preview.pages,
        inputs: preview.inputs,
        code_release: preview.code,
        live_code_release: live.code,
        ...(preview.preparedFor ? { prepared_for_code: preview.preparedFor } : {}),
        ...(preview.migration ? { preview_update: 'migration', source_revision: `git:${COMMIT}` } : {}),
      },
      operations: [...operations],
    };
  }
}

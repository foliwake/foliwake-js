// The rules of Varnish in the fake engine (fake-docker.js): the files in the volume that the server and Varnish share,
// and the rules each Varnish runs. They follow from what the containers were started with, not from the settings on
// disk, as in compose.varnish.yaml: Varnish waits for its file, starts with what is in it, reloads it when the server
// writes it, goes on with the rules it has when it refuses the new ones, and dies when its file is gone.
const PAGES = 's0';

const valueIn = (container, key) =>
  container.Config.Env.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1) || null;

export class FakeVarnish {
  constructor() {
    /** By project: the files of the volume, each with the storage its rules keep slices in (null: none). */
    this.files = new Map();
    /** By project: the Varnish that runs, `{file, storages, rules}`; `rules` null while it waits for its file. */
    this.running = new Map();
    /** Projects whose Varnish ran rules that put pages among the slices. */
    this.mixed = new Set();
  }

  filesOf(project) {
    if (!this.files.has(project)) this.files.set(project, new Map());
    return this.files.get(project);
  }

  /** The server writes the rules when it starts; an engine that does not know slices writes none for them. */
  serverStarted(project, container, knowsSlices) {
    const output = valueIn(container, 'FOLIWAKE_CACHE_VCL_OUTPUT');
    if (output === null) return;
    const storage = knowsSlices ? valueIn(container, 'FOLIWAKE_CACHE_SLICE_STORAGE') : null;
    this.filesOf(project).set(output.split('/').at(-1), storage);
    this.load(project);
  }

  varnishStarted(project, container, command) {
    const script = command.at(-1);
    const named = [...script.matchAll(/-s "(\w+)=malloc/g)].map(([, name]) => name);
    const [, file] = /vcl=\/etc\/varnish\/foliwake\/(\S+)/.exec(script);
    this.running.set(project, { file, storages: [PAGES, ...named], rules: null });
    this.load(project);
  }

  stopped(project) {
    this.running.delete(project);
  }

  removeFile(project, file) {
    this.filesOf(project).delete(file);
    const varnish = this.running.get(project);
    if (varnish?.file === file && varnish.rules) this.running.delete(project);
  }

  /** Varnish reads its file: rules that name a storage it lacks are refused. */
  load(project) {
    const varnish = this.running.get(project);
    const files = this.filesOf(project);
    if (!varnish || !files.has(varnish.file)) return;
    const storage = files.get(varnish.file);
    if (storage !== null && !varnish.storages.includes(storage)) return;
    varnish.rules = { storage };
    if (storage === null && varnish.storages.length > 1) this.mixed.add(project);
  }

  /** What a request for a slice address gets: the mark of the rules, or the error of a Varnish that does not listen. */
  answer(project) {
    const rules = this.running.get(project)?.rules;
    return rules ? { mark: rules.storage } : { refused: 'ECONNREFUSED' };
  }
}

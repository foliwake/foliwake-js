// The media catalog of the fake files server (fake-files-api.js), as far as the `foliwake asset` commands use it: items
// in memory with versions, revisions, former names and answers kept by request id. The rules themselves are the
// engine's, whose own tests hold them; a test here overrides `intercept` to play a failure.
import { createHash } from 'node:crypto';

import { isItemPath } from '../../packages/cli/dist/media/names.js';

/** The kind of an item by the extension of its file, as the journal of the catalog has it. */
const KINDS = {
  ...{ jpg: 'image', png: 'image', webp: 'image', gif: 'image', avif: 'image', svg: 'image' },
  ...{ mp3: 'audio', csv: 'text', json: 'text', txt: 'text', geojson: 'geojson', fwix: 'indexed', fwdl: 'file' },
  mp4: 'video',
};

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

/** The id of the item a request makes: a function of the request, as in the engine. */
function itemIdOf(site, request) {
  const digest = createHash('sha256')
    .update(JSON.stringify(['catalog-item/1', site, request]))
    .digest();
  return `as_${[...digest.subarray(0, 20)].map((byte) => CROCKFORD[byte & 31]).join('')}`;
}

const refusal = (code, category, message, retryable = false) => ({ code, category, message, retryable });

/** The advice of the engine to a client of its API. */
const wayOutOf = (ext) =>
  'To keep the file as it is, only to be downloaded, upload it with the extension "fwdl" and name it with ext ' +
  `"fwdl" and original "${ext}".`;

const VIDEO_NOT_ALLOWED =
  'The media catalog of this site does not take a video: "files.allow" of the site does not name "video". ' +
  wayOutOf('mp4');

class Refused extends Error {
  constructor(status, coreError) {
    super(coreError.message);
    this.status = status;
    this.coreError = coreError;
  }
}

const unknown = () => new Refused(404, refusal('MEDIA_ITEM_UNKNOWN', 'not_found', 'No such item.'));

export function fakeCatalog(stored) {
  const items = [];
  const answers = new Map();
  const requests = [];
  let lastId = 0;

  const find = (name) =>
    items.find((item) => `~${item.id}` === name || item.path === name || item.aliases.includes(name));

  function required(name, rev) {
    const item = find(name);
    if (!item) throw unknown();
    if (rev !== undefined && rev !== item.rev) {
      throw new Refused(409, refusal('CATALOG_ITEM_CHANGED', 'conflict', 'The item changed.'));
    }
    return item;
  }

  const isKnown = (ext) => {
    if (ext === 'mp4') return catalog.videos !== 'unknown';
    return ext === 'svg' ? catalog.svg !== 'unknown' : KINDS[ext] !== undefined;
  };

  /** The file as a version names it: of a format the catalog knows, and with `original` exactly for a download. */
  function requireNamed({ ext, original }) {
    if (!catalog.takesFiles && original !== undefined) throw unknownWord('file');
    if (!isKnown(ext) || (!catalog.takesFiles && KINDS[ext] !== 'image')) {
      const text = `"${ext}" is no format the media catalog knows. ${wayOutOf(ext)}`;
      throw new Refused(422, refusal('MEDIA_KIND_UNSUPPORTED', 'refused', text));
    }
    if (ext === 'mp4' && catalog.videos === 'not-allowed') {
      throw new Refused(422, refusal('FILE_KIND_NOT_ALLOWED', 'refused', VIDEO_NOT_ALLOWED));
    }
    if ((ext === 'fwdl') === (original !== undefined)) return;
    throw new Refused(400, refusal('MEDIA_FILE_INVALID', 'invalid', '`original` is for downloads, and only for them.'));
  }

  /** Why a plan refuses the file for what it is; a word an older server does not know ends the whole question. */
  function namingProblem(file) {
    try {
      requireNamed(file);
      return undefined;
    } catch (error) {
      if (error.coreError?.category !== 'refused') throw error;
      return { code: error.coreError.code, message: error.message };
    }
  }

  function requireStored(file) {
    const { sha256, ext } = file;
    requireNamed(file);
    if (catalog.unverified.has(sha256)) {
      throw new Refused(409, refusal('MEDIA_FILE_NOT_VERIFIED', 'conflict', 'Its check has not ended.'));
    }
    if (stored().has(`${sha256}.${ext}`)) return;
    throw new Refused(404, refusal('MEDIA_FILE_NOT_STORED', 'not_found', 'Upload it first.'));
  }

  const refuse409 = (code, message) => new Refused(409, refusal(code, 'conflict', message));
  /** An item for a change that one in the trash does not take. */
  function active(name, rev) {
    if (find(name)?.state === 'trashed') throw refuse409('CATALOG_ITEM_TRASHED', 'The item is in the trash.');
    return required(name, rev);
  }
  /** What the server tells of an item: one older than the trash (`catalog.hasTrash` false) says nothing of a state. */
  const told = ({ state, trashed, ...item }) => (catalog.hasTrash ? { ...item, state, trashed } : item);
  const NOT_TRASHED = { state: 'active', trashed: null };

  function version(n, { original = null, ...file }) {
    const size = KINDS[file.ext] === 'image' ? { width: 4, height: 3 } : { width: null, height: null };
    const told = catalog.takesFiles ? { original } : {};
    return { n, ...file, ...told, at: '2026-01-05T09:00:00Z', by: 'acct_1', ...size };
  }
  const currentOf = (item) => item.versions.find(({ n }) => n === item.current);

  function shows(item, { sha256, ext, original = null }) {
    const current = currentOf(item);
    return current.sha256 === sha256 && current.ext === ext && (current.original ?? null) === original;
  }

  /** An item that shows the same bytes in the same format, whatever their original extension was. */
  function duplicateOf({ sha256, ext }) {
    return items.find((item) => {
      const current = currentOf(item);
      return item.state === 'active' && current.sha256 === sha256 && current.ext === ext;
    });
  }

  function create({ site, request, path, file, title = path.split('/').at(-1), allowDuplicate, ...words }) {
    const { alt = null, tags = [] } = words;
    requireStored(file);
    const there = find(path);
    if (there?.state === 'trashed') throw refuse409('MEDIA_NAME_TRASHED', 'The name is of a picture in the trash.');
    if (there && shows(there, file)) return { outcome: 'unchanged', item: there };
    if (there) throw new Refused(409, refusal('CATALOG_NAME_TAKEN', 'conflict', 'Another item has this path.'));
    const same = duplicateOf(file);
    if (same && !allowDuplicate) {
      throw new Refused(409, refusal('MEDIA_DUPLICATE', 'conflict', `This file is there already, as "${same.path}".`));
    }
    const id = itemIdOf(site, request);
    const created = { at: '2026-01-05T09:00:00Z', by: 'acct_1' };
    const texts = { title, alt, tags: [...tags].sort() };
    const rev = Object.values(words).some((word) => word !== undefined) ? 2 : 1; // the words are a change of their own
    const item = { id, path, kind: KINDS[file.ext], ...texts, rev, aliases: [], created, current: 1, ...NOT_TRASHED };
    items.push({ ...item, versions: [version(1, file)] });
    return { outcome: 'created', item: items.at(-1) };
  }

  const CHANGES = {
    'media.create': create,
    'media.addVersion': ({ item: name, rev, file }) => {
      requireStored(file);
      const item = active(name, rev);
      if (KINDS[file.ext] !== item.kind) throw refuse409('CATALOG_KIND_DIFFERS', 'The item is of another kind.');
      if (shows(item, file)) return { outcome: 'unchanged', item };
      item.versions.push(version(item.versions.length + 1, file));
      item.current = item.versions.length;
      return { outcome: 'changed', item };
    },
    'media.edit': ({ item: name, rev, title, alt, tags }) => {
      const item = active(name, rev);
      Object.assign(item, JSON.parse(JSON.stringify({ title, alt, tags })));
      return { outcome: 'changed', item };
    },
    'media.trash': ({ item: name, rev }) => {
      const item = required(name, rev);
      const pages = catalog.shown[item.path] ?? [];
      if (pages.length > 0)
        throw refuse409('MEDIA_ITEM_IN_USE', `A page shows it: ${pages.map(({ id }) => `/${id}`)}.`);
      Object.assign(item, { state: 'trashed', trashed: { at: '2026-01-06T09:00:00Z', by: 'acct_1' } });
      return { outcome: 'changed', item };
    },
    'media.restore': ({ item: name, rev }) => {
      const item = Object.assign(required(name, rev), NOT_TRASHED);
      return { outcome: 'changed', item };
    },
    'media.move': ({ item: name, rev, to }) => {
      const item = active(name, rev);
      if (find(to) && find(to) !== item)
        throw new Refused(409, refusal('CATALOG_NAME_TAKEN', 'conflict', 'Another item has this path.'));
      item.aliases = [...item.aliases.filter((alias) => alias !== to), item.path];
      item.path = to;
      return { outcome: 'changed', item };
    },
  };

  const fits = (item, { folder, query, kind, trashed = false, tags = [] }) =>
    (item.state === 'trashed') === trashed &&
    (kind === undefined || item.kind === kind) &&
    (folder === undefined || item.path.startsWith(`${folder}/`)) &&
    (query === undefined || JSON.stringify([item.path, item.title, item.alt, item.tags]).includes(query)) &&
    tags.every((tag) => item.tags.includes(tag));

  // The cursor is the last path, as the engine's: an item that is renamed meanwhile can be missed. One item an answer
  // unless a test says more, so that a client that stops at the first page is seen.
  function list(input) {
    if (input.trashed !== undefined && !catalog.hasTrash) throw unknownWord();
    if (input.kind === 'video' && catalog.videos === 'unknown') throw wrongValue('kind');
    const all = items.filter((item) => fits(item, input)).sort((a, b) => (a.path < b.path ? -1 : 1));
    const rest = all.filter(({ path }) => input.cursor === undefined || path > input.cursor);
    const page = rest.slice(0, Math.min(catalog.pageMax, input.limit ?? 50));
    const cursor = page.length < rest.length ? page.at(-1).path : null;
    return { items: page.map((item) => ({ ...item, current: currentOf(item) })), total: all.length, cursor };
  }

  const unknownWord = (path = '') => invalidInput(path, 'holds an unknown key');
  const wrongValue = (path) => invalidInput(path, 'is not valid');

  function invalidInput(path, message) {
    const fields = [{ path, message }];
    return new Refused(400, { ...refusal('INVALID_INPUT', 'invalid', 'The input is not valid.'), fields });
  }

  /** Only a server that knows drafts takes `versions`; it tells the newest `historyMax` of them. */
  function resolve(input) {
    const { site, names, versions, ...others } = input;
    if (!names.every((name) => name.startsWith('~') || isItemPath(name))) throw wrongValue('names');
    if (Object.keys(others).length > 0 || (versions !== undefined && !catalog.tellsVersions)) {
      throw unknownWord();
    }
    const toldOf = (item) => {
      const { versions: all, aliases: _aliases, created: _created, ...fields } = item;
      const told = { ...fields, current: currentOf(item), size: null };
      if (!versions) return told;
      const newest = all.slice(-catalog.historyMax).map(({ n, sha256, ext }) => ({ n, sha256, ext }));
      return { ...told, versions: newest, versionsComplete: newest.length === all.length };
    };
    const answerTo = (name) => ({ name, item: find(name) ? toldOf(find(name)) : null, near: [] });
    // A name given twice has one answer, and no client may count on the order.
    return { maxBytes: catalog.maxBytes, names: [...new Set(names)].reverse().map(answerTo) };
  }

  /** What `create` would meet, without looking at what is stored; `catalog.refuses` plays a rule of the server. */
  function createPlan({ files }) {
    const judged = ({ path, file }) => {
      const problem = catalog.refuses(path, file) ?? namingProblem(file);
      if (problem) return { outcome: 'refused', item: null, problem };
      const there = find(path);
      const same = duplicateOf(file);
      if (there?.state === 'trashed')
        return { outcome: 'trashed', item: { id: there.id, path: there.path }, problem: null };
      const met = there ?? same ?? null;
      const outcome = there ? (shows(there, file) ? 'unchanged' : 'taken') : same && 'duplicate';
      return { outcome: outcome ?? 'new', item: met && { id: met.id, path: met.path }, problem: null };
    };
    return { files: files.map(judged) };
  }

  /** The pages `catalog.shown` lists for the item, each with the current version unless it says others. */
  function uses({ item: name }) {
    const item = required(name);
    const all = (catalog.shown[item.path] ?? []).map((page) => usingPage(page, item.current));
    const counted = (channel) => {
      const on = all.map((page) => page[channel]).filter((shown) => shown !== null);
      const numbers = [...new Set(on.flatMap(({ versions }) => versions))].sort((a, b) => b - a);
      const pagesOf = (n) => on.filter(({ versions }) => versions.includes(n)).length;
      return { pages: on.length, versions: numbers.map((n) => ({ n, pages: pagesOf(n) })) };
    };
    const { id, current, rev } = item;
    const sources = { has: all.length, gone: 0, unknown: 0 };
    const told = { total: all.length, pages: all.slice(0, catalog.usesMax) };
    return { item: id, current, rev, live: counted('live'), preview: counted('preview'), sources, ...told };
  }

  /** A page of the answer from `{ id, live?, preview?, … }`: the versions of a channel, null for none. */
  function usingPage(
    { id, path = `/${id}`, live = null, preview = null, title = null, shared = null, ...as },
    current,
  ) {
    // `liveAs`, `previewAs`: its path and slot in that channel, where they are others.
    const on = (versions, other) =>
      versions && { path, shared, versions: versions === true ? [current] : versions, link: null, ...other };
    const channels = { live: on(live, as.liveAs), preview: on(preview, as.previewAs) };
    return { id, title, path, shared, source: 'has', ...channels };
  }

  /** The items that `catalog.shown` lists no page for, those with the oldest version first. */
  function unused(input) {
    const { live, preview } = catalog.releases;
    const from = { live, preview, catalog: { revision: requests.length } };
    if ([live, preview].some(({ state }) => state === 'unread')) {
      return { ...from, complete: false, total: null, bytes: null, items: [] };
    }
    const byAge = (a, b) => (currentOf(a).at < currentOf(b).at ? -1 : 1);
    const all = items.filter((item) => fits(item, input) && !catalog.shown[item.path]?.length).sort(byAge);
    const rows = all.map((item) => {
      const { n, bytes, at, original } = currentOf(item);
      const { id, path, kind, title } = item;
      return { id, path, kind, title, original: original ?? null, current: { n, bytes, at } };
    });
    const bytes = rows.reduce((sum, { current }) => sum + current.bytes, 0);
    const told = { complete: rows.length <= catalog.unusedMax, total: rows.length, bytes };
    return { ...from, ...told, items: rows.slice(0, catalog.unusedMax) };
  }

  function change(name, input) {
    const known = answers.get(input.request);
    if (known) return known;
    const { outcome, item } = CHANGES[name](input);
    if (outcome === 'changed') item.rev += 1;
    // The first answer of a request is kept: a retry gets it, whatever changed the item since.
    const answer = structuredClone({ request: input.request, outcome, item });
    if (outcome !== 'unchanged') answers.set(input.request, answer); // nothing was written, so nothing is recorded
    return answer;
  }

  function answer(name, input) {
    if (name === 'media.list') return list(input);
    if (name === 'media.resolve') return resolve(input);
    if (name === 'media.createPlan') return createPlan(input);
    if (name === 'media.uses') return uses(input);
    if (name === 'media.unused') return unused(input);
    if (name === 'media.get') return told(required(input.item));
    if (name === 'media.request') {
      return { request: input.request, state: answers.has(input.request) ? 'applied' : 'unknown', reason: null };
    }
    return change(name, input);
  }

  const catalog = {
    items,
    requests,
    find,
    /** An item with a version for each `{ sha256, ext }`, the last one current unless `current` says another. */
    put(path, files, { current = files.length, aliases = [] } = {}) {
      const id = `as_${String((lastId += 1)).padStart(20, '0')}`;
      const versions = files.map((file, at) => version(at + 1, { bytes: 1, ...file }));
      const texts = { title: path, alt: null, tags: [], created: { at: '', by: 'acct_1' } };
      items.push({ id, path, kind: KINDS[files[0].ext], ...texts, rev: 1, aliases, current, versions, ...NOT_TRASHED });
    },
    /** What `media.resolve` tells: false plays a server older than the question about versions. */
    tellsVersions: true,
    /** Saves a change whose own answer said nothing of it, as an entry that lands after its caller gave up. */
    saveLate: (name, input) => void change(name, input),
    /** False plays a server whose catalog takes pictures only. */
    takesFiles: true,
    /** `not-allowed`: the site does not name the kind; `unknown`: the server is older than it. */
    videos: 'taken',
    /** `unknown`: the server is older than SVG pictures. */
    svg: 'taken',
    /** The SHA-256 of stored files whose check has not ended; a batch that answers `present` ends it. */
    unverified: new Set(),
    /** False plays a server older than the trash. */
    hasTrash: true,
    /** The items of one page of `media.list`, however many a client asks for. */
    pageMax: 1,
    /** The path of an item → the pages that show it: `[{ id, live: true | [1], preview, … }]`. */
    shown: {},
    /** The pages `media.uses` names at most; it counts all. */
    usesMax: 200,
    /** What `media.unused` says of the releases it read, and the most items it names. */
    releases: {
      live: { state: 'read', release: 'sr_live', pages: 3 },
      preview: { state: 'read', release: 'sr_preview', pages: 4 },
    },
    unusedMax: 5000,
    /** (path, file) → `{ code, message }` for a picture `media.createPlan` refuses, or undefined. */
    refuses: () => undefined,
    historyMax: 50,
    maxBytes: 10 * 1024 * 1024,
    /** (name, input, answered) → `lost` to cut the connection once the call is done, a core error, or undefined. */
    intercept: () => undefined,
    /** (name, data) → the answer that is sent in its place: plays a server that answers wrongly. */
    alter: (_name, data) => data,
    /** The HTTP answer of one call: { status, body }, or `lost`. */
    call(name, input) {
      requests.push({ name, input });
      try {
        const planned = this.intercept(name, input);
        // Saved, as the server says when only the answer could not be read; any other failure comes before the work.
        if (planned?.code === 'MEDIA_ANSWER_UNAVAILABLE') answer(name, input);
        if (planned?.code) throw new Refused(503, planned);
        const data = this.alter(name, structuredClone(answer(name, input)));
        return planned === 'lost' ? 'lost' : { status: 200, body: { result: { data } } };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const data = { code: 'X', httpStatus: error.status, path: name, coreError: error.coreError };
        return { status: error.status, body: { error: { message: error.message, code: -32000, data } } };
      }
    },
  };
  return catalog;
}

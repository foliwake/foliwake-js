// The models and collections of structured content: `models/<name>.json` and `collections/<name>.json` of site code,
// parsed and checked together by the engine's own code (engine/, copied by tools/structured-content-sync.mjs), so a
// file refused here is refused by the engine with the same code, message and JSON path. Only the files are checked:
// the table a collection is derived from is a source of the site, read by the engine (`foliwake collection check`).
//
// The engine stops at its first refusal; here each file is parsed on its own, so every file reports its first
// problem. The files are checked together only when each one parses, as the engine would then.
import { TabularError } from './engine/tabular-core/errors.js';
import { type Collection, parseCollection } from './engine/tabular-core/structured/collection.js';
import { type Model, parseModel } from './engine/tabular-core/structured/model.js';
import { type CollectionSite, checkCollectionSite } from './engine/tabular-core/structured/site.js';
import { type Diagnostic, makeDiagnostic } from './formats/diagnostics.js';
import { jsonPointerPosition } from './formats/json-position.js';
import { REFERENCES_ROOT } from './references/tables.js';

export type { Collection, CollectionSite, Model };

/** The two folders of site code that hold models and collections. */
export const COLLECTION_ROOTS: readonly string[] = Object.freeze(['models', 'collections']);

/** `models/<name>.json` or `collections/<name>.json`: one level, a JSON file. */
const COLLECTION_FILE = /^(models|collections)\/([^/]+)\.json$/;

/** `references/<kind>.json`: a reference table, whose kind is a name a collection cannot have. */
const REFERENCE_FILE = new RegExp(`^${REFERENCES_ROOT}/([^/]+)\\.json$`);

/** A model or collection file of a code release, by its path. */
interface CollectionFile {
  file: string;
  root: 'models' | 'collections';
  name: string;
  text: string;
}

export interface CollectionCheck {
  /** the models and collections, checked together; null when the code has none or one of them is refused */
  site: CollectionSite | null;
  diagnostics: Diagnostic[];
}

/** True for a release path that is a model or collection file. */
export function isCollectionFile(relative: string): boolean {
  return COLLECTION_FILE.test(relative);
}

/** The engine reads these files as `Buffer.toString('utf8')`, which keeps a byte order mark (and refuses the file). */
const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });

function collectionFilesOf(files: ReadonlyMap<string, Uint8Array>): CollectionFile[] {
  const found: CollectionFile[] = [];
  for (const [file, bytes] of files) {
    const match = COLLECTION_FILE.exec(file);
    if (match) found.push({ file, root: match[1] as CollectionFile['root'], name: match[2], text: UTF8.decode(bytes) });
  }
  return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

const escapeSegment = (segment: string) => segment.replace(/~/g, '~0').replace(/\//g, '~1');

/** The segments of a JSON path read without its file: `.name` and `[index]`, a name never holding `.` or `[`. */
function plainSegments(rest: string): string[] {
  return [...rest.matchAll(/\.([^.[]*)|\[(\d+)\]/g)].map(([, name, index]) => name ?? index);
}

/** Whether `rest` goes on with the member `key`: `.key`, then the end, `.` or `[`. */
function startsWithMember(rest: string, key: string): boolean {
  const next = rest.charAt(key.length + 1);
  return rest.startsWith(`.${key}`) && (next === '' || next === '.' || next === '[');
}

/** The items of an array a path goes on with (`[2]…`), resolved further. */
function itemSegments(value: JsonValue[], rest: string): string[] | null {
  const match = /^\[(\d+)\]/.exec(rest);
  if (match === null || Number(match[1]) >= value.length) return null;
  const tail = segmentsIn(value[Number(match[1])], rest.slice(match[0].length));
  return tail === null ? null : [match[1], ...tail];
}

/** The members of an object a path goes on with: its own keys first (longest first), else one missing last member. */
function memberSegments(value: { [key: string]: JsonValue }, rest: string): string[] | null {
  const keys = Object.keys(value).filter((key) => startsWithMember(rest, key));
  for (const key of keys.sort((a, b) => b.length - a.length)) {
    const tail = segmentsIn(value[key], rest.slice(key.length + 1));
    if (tail !== null) return [key, ...tail];
  }
  const missing = rest.slice(1);
  return rest.startsWith('.') && !/[.[]/.test(missing) ? [missing] : null;
}

/** The segments of the rest of a JSON path, as the members and items of `value` it names; null if it names none. */
function segmentsIn(value: JsonValue, rest: string): string[] | null {
  if (rest === '') return [];
  if (Array.isArray(value)) return itemSegments(value, rest);
  if (value !== null && typeof value === 'object') return memberSegments(value, rest);
  return null;
}

function parsedJson(text: string): { value: JsonValue } | null {
  try {
    return { value: JSON.parse(text) as JsonValue };
  } catch {
    return null;
  }
}

/**
 * The JSON pointer of an engine JSON path: `$.fields[2].pattern` is `/fields/2/pattern`. The engine joins member
 * names with `.` as they are, so a key such as `a.b` or `x[0]` is found in the file's JSON `text` when it is given.
 */
export function pointerOfPath(jsonPath: string, text?: string): string {
  const rest = jsonPath.slice(1);
  const json = text === undefined ? null : parsedJson(text);
  const segments = (json === null ? null : segmentsIn(json.value, rest)) ?? plainSegments(rest);
  return segments.map((segment) => `/${escapeSegment(segment)}`).join('');
}

/** The file a refusal of checkCollectionSite names at the start of its message (the engine's `inFile`). */
function fileOfMessage(message: string): string | null {
  return /^((?:models|collections)\/[^/ ]+\.json) /.exec(message)?.[1] ?? null;
}

/** An engine refusal as a diagnostic: the file, the line and column of its JSON path, the engine's own text. */
function refusalDiagnostic(error: TabularError, file: string, texts: ReadonlyMap<string, string>): Diagnostic {
  const text = texts.get(file);
  const field = error.path === null || error.path === '$' ? null : pointerOfPath(error.path, text);
  // A refusal of the whole file is at its start (a byte order mark or a space before the JSON included).
  const position = text === undefined || field === null ? {} : jsonPointerPosition(text, field);
  const message = error.message.startsWith(`${file} `) ? error.message.slice(file.length + 1) : error.message;
  return makeDiagnostic({ code: error.code, file, ...position, field, message });
}

type Attempt<T> = { value: T; refusal?: undefined } | { value?: undefined; refusal: TabularError };

/** Runs one of the engine's checks: its value, or its refusal; any other error is thrown on. */
function attempt<T>(check: () => T): Attempt<T> {
  try {
    return { value: check() };
  } catch (error) {
    if (error instanceof TabularError) return { refusal: error };
    throw error;
  }
}

interface Parsed {
  models: Model[];
  collections: Collection[];
}

/** Every file parsed on its own, its refusal reported; the models and collections, or null after a refusal. */
function parseFiles(found: readonly CollectionFile[], texts: ReadonlyMap<string, string>, out: Diagnostic[]) {
  const parsed: Parsed = { models: [], collections: [] };
  for (const { file, root, name, text } of found) {
    const model = root === 'models' ? attempt(() => parseModel(name, text)) : null;
    const collection = root === 'collections' ? attempt(() => parseCollection(name, text)) : null;
    const refusal = model?.refusal ?? collection?.refusal;
    if (refusal !== undefined) out.push(refusalDiagnostic(refusal, file, texts));
    if (model?.value) parsed.models.push(model.value);
    if (collection?.value) parsed.collections.push(collection.value);
  }
  return out.length === 0 ? parsed : null;
}

/** The models and collections checked together, as the engine checks a code release. */
function checkSite(parsed: Parsed, texts: ReadonlyMap<string, string>): CollectionCheck {
  const checked = attempt(() => checkCollectionSite(parsed.models, parsed.collections));
  if (checked.refusal === undefined) return { site: checked.value, diagnostics: [] };
  const file = fileOfMessage(checked.refusal.message) ?? 'collections';
  return { site: null, diagnostics: [refusalDiagnostic(checked.refusal, file, texts)] };
}

/**
 * Until references move to collections, one name is a reference kind (`references/<kind>.json`) or a collection
 * (`collections/<name>.json`), never both: a reference `<name>:<key>` would have two meanings. The engine's rule.
 */
function sharedNameDiagnostics(files: ReadonlyMap<string, Uint8Array>, found: readonly CollectionFile[]) {
  const kinds = new Set([...files.keys()].map((file) => REFERENCE_FILE.exec(file)?.[1]).filter(Boolean));
  const shared = found.filter((entry) => entry.root === 'collections' && kinds.has(entry.name));
  return shared.map(({ file, name }) =>
    makeDiagnostic({
      code: 'COLLECTION_CONFIG_INVALID',
      file,
      message: `"${name}" is both a reference kind and a collection; rename one`,
      fix: `Rename ${file} or ${REFERENCES_ROOT}/${name}.json.`,
    }),
  );
}

/** Checks the model and collection files among the captured files of a code release. */
export function checkCollections(files: ReadonlyMap<string, Uint8Array>): CollectionCheck {
  const found = collectionFilesOf(files);
  const shared = sharedNameDiagnostics(files, found);
  if (found.length === 0) return { site: null, diagnostics: shared };
  const texts = new Map(found.map((entry) => [entry.file, entry.text]));
  const diagnostics: Diagnostic[] = [];
  const parsed = parseFiles(found, texts, diagnostics);
  if (parsed === null) return { site: null, diagnostics: [...diagnostics, ...shared] };
  const checked = checkSite(parsed, texts);
  return { site: shared.length > 0 ? null : checked.site, diagnostics: [...checked.diagnostics, ...shared] };
}

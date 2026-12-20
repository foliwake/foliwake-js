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

const UTF8 = new TextDecoder();

function collectionFilesOf(files: ReadonlyMap<string, Uint8Array>): CollectionFile[] {
  const found: CollectionFile[] = [];
  for (const [file, bytes] of files) {
    const match = COLLECTION_FILE.exec(file);
    if (match) found.push({ file, root: match[1] as CollectionFile['root'], name: match[2], text: UTF8.decode(bytes) });
  }
  return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** The JSON pointer of an engine JSON path: `$.fields[2].pattern` is `/fields/2/pattern`. */
export function pointerOfPath(jsonPath: string): string {
  const escape = (segment: string) => segment.replace(/~/g, '~0').replace(/\//g, '~1');
  const segments = [...jsonPath.slice(1).matchAll(/\.([^.[]+)|\[(\d+)\]/g)];
  return segments.map(([, name, index]) => `/${escape(name ?? index)}`).join('');
}

/** The file a refusal of checkCollectionSite names at the start of its message (the engine's `inFile`). */
function fileOfMessage(message: string): string | null {
  return /^((?:models|collections)\/[^/ ]+\.json) /.exec(message)?.[1] ?? null;
}

/** An engine refusal as a diagnostic: the file, the line and column of its JSON path, the engine's own text. */
function refusalDiagnostic(error: TabularError, file: string, texts: ReadonlyMap<string, string>): Diagnostic {
  const pointer = error.path === null ? null : pointerOfPath(error.path);
  const text = texts.get(file);
  const position = text === undefined || pointer === null ? {} : jsonPointerPosition(text, pointer);
  const message = error.message.startsWith(`${file} `) ? error.message.slice(file.length + 1) : error.message;
  return makeDiagnostic({ code: error.code, file, ...position, field: pointer || null, message });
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
  return { site: checked.site, diagnostics: [...checked.diagnostics, ...shared] };
}

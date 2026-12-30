// The redirect tables of site.yaml (`redirects.from`): where the tables of old and new addresses lie.
// The same keys, limits and rules as the engine's redirect-settings.ts, so a site checked here passes there.
//
//   redirects:
//     from:
//       - path: moves.csv                              # a CSV file of the source `content`
//       - { source: articles, path: Moves, tab: Old }  # a tab of a Google Sheet
//
// Whether the source has the table, and what its rows say, is checked by the engine.
import { isMap, isPair, isScalar, isSeq } from './yaml.js';

/** One table of `redirects.from`. */
export interface RedirectSource {
  /** The ID of the content source that holds the table. */
  source: string;
  /** The path of a CSV file (`moves.csv`), or of a Google Sheet without an extension. */
  path: string;
  /** The tab of a Google Sheet; null: none is named. */
  tab: string | null;
}

type Report = (node: unknown, field: string, message: string) => void;

function text(node: unknown, max: number): string | null {
  if (!isScalar(node) || typeof node.value !== 'string') return null;
  const value = node.value;
  if (!value.trim() || value.length > max || /[\p{Cc}]/u.test(value)) return null;
  return value.normalize('NFC');
}

function sourceOf(item: unknown): RedirectSource | null {
  if (!isMap(item)) return null;
  const fields = new Map<string, unknown>();
  for (const pair of item.items) {
    if (!isPair(pair)) return null;
    const key = text(pair.key, 10);
    if (!key || !['source', 'path', 'tab'].includes(key)) return null;
    fields.set(key, pair.value);
  }
  const source = fields.has('source') ? text(fields.get('source'), 40) : 'content';
  const path = text(fields.get('path'), 512);
  const tab = text(fields.get('tab'), 100);
  if (!source || !/^[a-z][a-z0-9-]*$/.test(source)) return null;
  if (!path || /[\\?#]|\.jsonl?$/i.test(path) || path.split('/').some((s) => !s || s === '.' || s === '..'))
    return null;
  if (fields.has('tab') && (!tab || /\.csv$/i.test(path))) return null;
  return { source, path, tab };
}

/** Reads the value of `redirects`; every problem goes to `report`. */
export function readRedirects(node: unknown, report: Report): RedirectSource[] {
  const pair = isMap(node) && node.items.length === 1 ? node.items[0] : null;
  const list = isPair(pair) && text(pair.key, 4) === 'from' ? pair.value : null;
  if (!isSeq(list) || !list.items.length || list.items.length > 32) {
    report(node, 'redirects', 'needs a from list with 1 to 32 tables');
    return [];
  }
  const sources: RedirectSource[] = [];
  const seen = new Set<string>();
  for (const item of list.items) {
    const from = sourceOf(item);
    if (!from) {
      report(item, 'redirects.from', 'needs a relative CSV or Sheet path, optional source and a tab only for a Sheet');
      continue;
    }
    const key = JSON.stringify(from);
    if (seen.has(key)) report(item, 'redirects.from', 'lists the same table twice');
    seen.add(key);
    sources.push(from);
  }
  return sources;
}

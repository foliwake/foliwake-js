import { isSeq, isMap, parseDocument } from 'yaml';
import { ConnectRefused } from '../connect-choices.js';

/** Read the same committed site.yaml as the pushed code. A Sheet has a tab and no local file. */
export function redirectTables(text: string | null, sourceId: string): string[] {
  if (text === null) return [];
  const invalid = () => new ConnectRefused('Check redirects.from in site.yaml before pushing. No files were uploaded.');
  const doc = parseDocument(text, { version: '1.2', schema: 'core', uniqueKeys: true });
  if (doc.errors.length) throw invalid();
  const redirects = doc.get('redirects');
  if (redirects === undefined) return [];
  const from = doc.getIn(['redirects', 'from']);
  if (!isSeq(from)) throw invalid();
  const tables: string[] = [];
  for (const item of from.items) {
    if (!isMap(item)) throw invalid();
    const source = item.get('source') ?? 'content';
    const path = item.get('path');
    if (typeof source !== 'string' || typeof path !== 'string') throw invalid();
    if (source === sourceId && !item.has('tab') && /\.csv$/i.test(path)) tables.push(path.normalize('NFC'));
  }
  return tables;
}

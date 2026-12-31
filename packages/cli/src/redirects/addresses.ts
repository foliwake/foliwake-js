import { readFile, writeFile } from 'node:fs/promises';
import { refuse } from './read.js';

function csv(text: string) {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) refuse('The CSV file ends inside a quoted field.');
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ',' || c === '\n' || c === '\r' || c === undefined) {
      record.push(cell.trim());
      cell = '';
      closed = false;
      if (c === ',') continue;
      if (record.some(Boolean)) records.push(record);
      record = [];
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed || c === '"') refuse('Check the quotation marks in the CSV file.');
    else cell += c;
  }
  return records;
}

function columnOf(text: string, column?: string) {
  const records = csv(text);
  if (!records.length) return [];
  const header = records[0];
  const names = header.map((name) => name.toLowerCase());
  const matches = names
    .map((name, i) => ({
      i,
      selected: column ? name === column.toLowerCase() : /^(old[ _-]?)?(url|address|path|source)$/.test(name),
    }))
    .filter((item) => item.selected);
  const index = matches.length === 1 ? matches[0].i : -1;
  if (index < 0 && !column && header.length === 1) return records.map((row) => row[0]);
  if (index < 0) refuse('Name one CSV address column with --column.');
  return records.slice(1).map((row) => row[index] ?? '');
}

export function pathOf(address: string, index = 0) {
  const invalid = () => refuse(`Address ${index + 1} must be a path or an HTTP or HTTPS URL.`);
  if (/[\u0000-\u001f\u007f\\]/.test(address)) invalid();
  let path = address.split(/[?#]/, 1)[0];
  if (/^https?:\/\//i.test(address)) {
    try {
      path = new URL(address).pathname;
    } catch {
      invalid();
    }
  }
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 8192) invalid();
  return path;
}

export async function readPaths(file: string, column?: string) {
  const text = (await readFile(file, 'utf8').catch(() => refuse('Cannot read the address file.'))).replace(
    /^\ufeff/,
    '',
  );
  const cells =
    column || /\.csv$/i.test(file)
      ? columnOf(text, column)
      : text
          .split(/\r\n?|\n/)
          .map((line) => line.trim())
          .filter(Boolean);
  if (!cells.length) refuse('The file has no addresses.');
  return cells.map(pathOf);
}

export async function writeMissing(file: string, paths: string[]) {
  const rows = Array.from(new Set(paths), (path) => `"${path.replaceAll('"', '""')}",,`);
  const content = ['Source,Destination,Status', ...rows, ''].join('\r\n');
  await writeFile(file, content, { flag: 'wx', mode: 0o600 }).catch(() =>
    refuse('Cannot write --missing. Choose a new file.'),
  );
}

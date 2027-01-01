import { lstat, readFile, writeFile } from 'node:fs/promises';
import { oneLine } from '../lib/plain-text.js';
import { columnOf } from './address-csv.js';
import { refuse } from './read.js';

function parsePath(address: string) {
  if (/[\u0000-\u001f\u007f\\]/.test(address)) return null;
  let path = address.split(/[?#]/, 1)[0];
  if (/^https?:\/\//i.test(address)) {
    try {
      path = new URL(address).pathname;
    } catch {
      return null;
    }
  }
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 8192) return null;
  return path;
}

export function pathOf(address: string) {
  return parsePath(address) ?? refuse('Give a path or an HTTP or HTTPS URL.');
}

function excerpt(address: string) {
  const text = oneLine(address.split(/[?#]/, 1)[0].replace(/^(https?:\/\/)[^/]*@/i, '$1'));
  return text.length > 120 ? text.slice(0, 119) + '…' : text;
}

function textLines(text: string) {
  return text
    .split('\n')
    .map((value, index) => ({ line: index + 1, address: value.trim() }))
    .filter(({ address }) => address);
}

export async function readPaths(file: string, column: string | undefined, warn: (line: string) => void) {
  const raw = await readFile(file, 'utf8').catch(() => refuse('Cannot read the address file.'));
  const text = raw.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const cells = column || /\.csv$/i.test(file) ? columnOf(text, column) : textLines(text);
  const paths: string[] = [];
  let skipped = 0;
  for (const { line, address } of cells) {
    const path = parsePath(address);
    if (path !== null) paths.push(path);
    else {
      skipped++;
      if (skipped <= 15) warn(`Skipped line ${line} (invalid address) "${excerpt(address)}".`);
    }
  }
  if (skipped > 15) warn(`Skipped ${skipped} invalid addresses in total.`);
  if (!paths.length) refuse('The file has no usable addresses.');
  return paths;
}

const newFile = 'Cannot write --missing. Choose a new file.';

/** Fail before testing any addresses. The exclusive write still guards against a file appearing later. */
export async function checkMissing(file: string) {
  try {
    await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
  }
  refuse(newFile);
}

export async function writeMissing(file: string, paths: string[]) {
  const rows = Array.from(new Set(paths), (path) => `"${path.replaceAll('"', '""')}",,`);
  const content = ['Source,Destination,Status', ...rows, ''].join('\r\n');
  await writeFile(file, content, { flag: 'wx', mode: 0o600 }).catch(() => refuse(newFile));
}

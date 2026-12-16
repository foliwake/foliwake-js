// The cases that the engine's `foliwake index build` answered (tools/index-command-fixtures.mjs) and that this
// repository's command must answer in the same way (test/cli-index-command.test.js).
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES = path.dirname(fileURLToPath(import.meta.url));

const DATASET = ['--dataset', 'dataset.json'];

/** Good inputs, run in this folder: `stops.csv` has a byte order mark, CRLF, quotes and line breaks in its cells. */
export const BUILDS = [
  { name: 'stops', args: ['build', 'stops.csv', ...DATASET, '--file', 'stops', '--out', 'stops.fwix'] },
  {
    name: 'stops-near',
    args: ['build', 'stops.csv', ...DATASET, '--file', 'stops-near', '--out', 'stops-near.fwix', '--block-size', '4k'],
  },
  { name: 'by-line', args: ['build', 'stops.csv', ...DATASET, '--file', 'by-line', '--out', 'by-line.fwix'] },
  // One table, without the dataset document.
  { name: 'by-key', args: ['build', 'stops.csv', '--key', 'id', '--columns', 'name,line', '--out', 'by-key.fwix'] },
];

const HEADER = 'id,line,name,lat,lng,opened,is_public\n';
const GOOD = 'a,1,Ann,1.5,2.5,2020-01-01,true\n';

/** Inputs that are refused. */
export const REFUSALS = [
  { name: 'a key twice', csv: `${HEADER}${GOOD}b,1,Bo,1,2,,true\n${GOOD}` },
  { name: 'an empty key', csv: `${HEADER}${GOOD},1,Bo,1,2,,true\n` },
  { name: 'a wrong date', csv: `${HEADER}${GOOD}b,1,Bo,1,2,2020-02-30,true\n` },
  { name: 'a row cut short', csv: `${HEADER}${GOOD}b,1\n` },
  { name: 'an empty line at the end', csv: `${HEADER}${GOOD}\n` },
  { name: 'a key column with another name', csv: `stop_${HEADER}${GOOD}` },
  { name: 'a quote never closed', csv: `${HEADER}a,1,"Ann,1.5,2.5,,true\n` },
  { name: 'a quote inside a cell', csv: `${HEADER}a,1,An"n,1.5,2.5,,true\n` },
  { name: 'a header name twice', csv: 'id,id\na,b\n' },
  { name: 'an empty file', csv: '' },
  { name: 'JSONL: not JSON', jsonl: '{"id":"a","is_public":"true"}\n{"id":\n' },
  { name: 'JSONL: no key in the first object', jsonl: '{"name":"Ann","is_public":"true"}\n' },
  { name: 'JSONL: a key twice', jsonl: '{"id":"a","is_public":"true"}\n'.repeat(2) },
  { name: 'not UTF-8', csv: Buffer.from([...Buffer.from(`${HEADER}a,1,`), 0xe9, 0x0a]) },
];

/** The file of a refused input: its name, with the ending of its format. */
function inputOf(name) {
  const { jsonl } = REFUSALS.find((refusal) => refusal.name === name);
  return `${name.replaceAll(/[: ]+/g, '-')}.${jsonl === undefined ? 'csv' : 'jsonl'}`;
}

/** The command line of a refusal, for `refusalFolder()`. */
export const refusalArgs = (name) => ['build', inputOf(name), ...DATASET, '--file', 'stops', '--out', 'out.fwix'];

/** The same input as one table, without the dataset document; not every input is refused then. */
export const keyArgs = (name) => ['build', inputOf(name), '--key', 'id', '--out', 'out.fwix'];

/** A temporary folder with the dataset document and the inputs that are refused; the caller removes it. */
export function refusalFolder() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'foliwake-index-refusals-'));
  copyFileSync(path.join(FIXTURES, 'dataset.json'), path.join(folder, 'dataset.json'));
  for (const { name, csv, jsonl } of REFUSALS) writeFileSync(path.join(folder, inputOf(name)), csv ?? jsonl);
  return folder;
}

const SORTED_ROWS = 30_000;
/** A prime, so that every row comes once, in an order far from the one of the keys. */
const STEP = 7919;

function sortedRow(i) {
  const id = String((i * STEP) % SORTED_ROWS).padStart(6, '0');
  return `s${id},${(i % 9) + 1},Stop ${i},41.5,44.5,,true\n`;
}

/** A table larger than the sort buffer of SORTED_ARGS: its rows are sorted in files. Always the same text. */
export const sortedTable = () => HEADER + Array.from({ length: SORTED_ROWS }, (_, i) => sortedRow(i)).join('');

/** The same with one key twice, which is seen only when the sorted files are merged. */
export const sortedTableWithTwin = () => sortedTable() + sortedRow(0);

/** The command line for `sorted.csv` beside the dataset document; `work` is the folder of its temporary files. */
export const SORTED_ARGS = [
  ...['build', 'sorted.csv', ...DATASET, '--file', 'stops', '--out', 'sorted.fwix'],
  ...['--memory', '1m', '--work', 'work'],
];

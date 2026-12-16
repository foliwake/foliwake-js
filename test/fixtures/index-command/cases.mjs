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
  { name: 'not UTF-8', csv: Buffer.from([...Buffer.from(`${HEADER}a,1,`), 0xe9, 0x0a]) },
];

const inputOf = (name) => `${name.replaceAll(' ', '-')}.csv`;

/** The command line of a refusal, for `refusalFolder()`. */
export const refusalArgs = (name) => ['build', inputOf(name), ...DATASET, '--file', 'stops', '--out', 'out.fwix'];

/** The same input as one table, without the dataset document; not every input is refused then. */
export const keyArgs = (name) => ['build', inputOf(name), '--key', 'id', '--out', 'out.fwix'];

/** A temporary folder with the dataset document and the inputs that are refused; the caller removes it. */
export function refusalFolder() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'foliwake-index-refusals-'));
  copyFileSync(path.join(FIXTURES, 'dataset.json'), path.join(folder, 'dataset.json'));
  for (const { name, csv } of REFUSALS) writeFileSync(path.join(folder, inputOf(name)), csv);
  return folder;
}

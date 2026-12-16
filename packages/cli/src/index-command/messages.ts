// What the `index` commands print for a refusal: the engine's line, then, where that line alone does not say it, how
// rows are counted and what to do.
import { describeIndexError as engineLine } from '../tabular/describe.js';

const RUN_AGAIN = 'Correct the data and run the command again; nothing was written to --out.';
const ROWS =
  'Rows are counted from 1 without the header line of a CSV file, through all input files in the order you named them.';
const RECORDS = 'Records of a CSV file are counted from 1, and record 1 is the header line.';
const NAMES =
  'If the value is there, compare the names in the data with the column names ("name" or "from") in the dataset ' +
  'document. A CSV file with another separator needs --delimiter.';

const NEXT_STEPS: Readonly<Record<string, string>> = {
  ROW_INVALID: `${ROWS} ${RUN_AGAIN}`,
  SECRET_IN_ROW: `${ROWS} ${RUN_AGAIN}`,
  INPUT_INVALID: RUN_AGAIN,
  DAMAGED: 'The file was changed or cut off after it was built. Build it again, or copy it again.',
  NOT_FWIX: 'This is no indexed file, or only a part of one. `foliwake index build` makes one from CSV or JSONL.',
};

/** A key column that is empty in the first row is mostly one that the data have under another name. */
const isNameProblem = (line: string): boolean => /: row 1: column .* a required value is missing$/.test(line);

/** Only a line about a record of a CSV file needs to say how those are counted; one about JSONL names the line. */
const isAboutRecord = (line: string): boolean => /: (CSV )?record \d+/.test(line);

/** The lines for a refusal of the rows, the format or the configuration; null for any other error. */
export function describeIndexError(error: unknown): string | null {
  const line = engineLine(error);
  if (line === null) return null;
  const next = NEXT_STEPS[(error as { code?: string }).code ?? ''];
  const names = isNameProblem(line) ? NAMES : undefined;
  const records = isAboutRecord(line) ? RECORDS : undefined;
  return [line, names, records, next].filter((each) => each !== undefined).join('\n');
}

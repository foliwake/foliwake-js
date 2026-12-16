// What the `index` commands print for a refusal: the engine's line, then, where that line alone does not say it, how
// rows are counted and what to do.
import { describeIndexError as engineLine } from '../tabular/describe.js';
import type { InputFormat } from '../tabular/input-rows.js';

const RUN_AGAIN = 'Correct the data and run the command again; nothing was written to --out.';

/** How rows and records are counted, and what to compare when the first row lacks its key. */
interface Words {
  rows: string;
  names: string;
}

const CSV: Words = {
  rows:
    'Rows are counted from 1 without the header line, through all input files in the order you named them. ' +
    'Records of one file are counted from 1, and record 1 is the header line.',
  names:
    'If the value is there, compare the header line with the column names ("name" or "from") in the dataset ' +
    'document. A file with another separator needs --delimiter.',
};

const JSONL: Words = {
  rows: 'Rows are counted from 1, through all input files in the order you named them; a row is one JSON object.',
  names:
    'If the value is there, compare the names in the object with the column names ("name" or "from") in the dataset ' +
    'document.',
};

/** For CSV and JSONL files in one build, when the refusal does not name one of them. */
const MIXED: Words = {
  rows:
    'Rows are counted from 1, through all input files in the order you named them; the header line of a CSV file is ' +
    'not counted.',
  names:
    'If the value is there, compare the names in the data with the column names ("name" or "from") in the dataset ' +
    'document.',
};

const WORDS: Readonly<Record<InputFormat | 'mixed', Words>> = { csv: CSV, jsonl: JSONL, mixed: MIXED };

const NEXT_STEPS: Readonly<Record<string, string>> = {
  DAMAGED: 'The file was changed or cut off after it was built. Build it again, or copy it again.',
  NOT_FWIX: 'This is no indexed file, or only a part of one. `foliwake index build` makes one from CSV or JSONL.',
};

/** The refusals that name a row, a record or a line of the input. */
const INPUT_CODES = new Set(['ROW_INVALID', 'SECRET_IN_ROW', 'INPUT_INVALID']);

/** The format of the input that an error is about, as the build knows it. */
const formats = new WeakMap<object, InputFormat | 'mixed'>();

/** Notes the format of the inputs of a build that failed; the engine's errors do not hold it. */
export function noteFormat(error: unknown, format: InputFormat | 'mixed'): void {
  if (error instanceof Error) formats.set(error, format);
}

/** A key column that is empty in the first row is mostly one that the data have under another name. */
const isNameProblem = (line: string): boolean => /: row 1: column .* a required value is missing$/.test(line);

/** A line with a number of a row or a record; one about JSONL text names the line of the file. */
const hasRowNumber = (line: string): boolean => /\b(rows?|record) \d+/.test(line);

function inputAdvice(line: string, format: InputFormat | 'mixed'): string[] {
  const words = WORDS[format];
  const names = isNameProblem(line) ? [words.names] : [];
  const rows = hasRowNumber(line) ? [words.rows] : [];
  return [...names, ...rows, RUN_AGAIN];
}

/** The lines for a refusal of the rows, the format or the configuration; null for any other error. */
export function describeIndexError(error: unknown): string | null {
  const line = engineLine(error);
  if (line === null) return null;
  const { code = '' } = error as { code?: string };
  if (INPUT_CODES.has(code)) return [line, ...inputAdvice(line, formats.get(error as Error) ?? 'mixed')].join('\n');
  const next = NEXT_STEPS[code];
  return next === undefined ? line : `${line}\n${next}`;
}

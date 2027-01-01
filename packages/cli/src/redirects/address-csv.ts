import { refuse } from './read.js';

interface CsvRecord {
  line: number;
  fields: string[];
}

/** Count physical lines even inside quoted cells. Only the first record chooses the separator. */
function* csv(text: string): Generator<CsvRecord> {
  let fields: string[] = [];
  let line = 1;
  let start = line;
  let cell = '';
  let quoted = false;
  let closed = false;
  let separator: string | undefined;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c === undefined) refuse(`The CSV record on line ${start} ends inside a quoted field.`);
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
      continue;
    }
    if (!separator && (c === ',' || c === ';')) {
      // In a headerless file, a semicolon can be part of the first path.
      separator = /^(?:https?:\/)?\//i.test(cell.trim()) ? ',' : c;
    }
    if (c === undefined || c === '\n' || c === separator) {
      fields.push(cell.trim());
      cell = '';
      closed = false;
      if (c !== undefined && c === separator) continue;
      if (fields.some(Boolean)) {
        yield { line: start, fields };
        separator ??= ',';
      }
      fields = [];
      start = line;
    } else if (c === '"' && !cell && !closed) quoted = true;
    else if (closed || c === '"') refuse(`Check the quotation marks on CSV line ${line}.`);
    else cell += c;
  }
}

export function* columnOf(text: string, column?: string) {
  const records = csv(text);
  const first = records.next();
  if (first.done) return;
  const header = first.value.fields;
  const matches = header
    .map((name, i) => ({ name: name.toLowerCase(), i }))
    .filter(({ name }) =>
      column ? name === column.toLowerCase() : /^(old[ _-]?)?(url|address|path|source)$/.test(name),
    );
  const single = !column && !matches.length && header.length === 1;
  if (!single && matches.length !== 1) refuse('Name one CSV address column with --column.');
  const index = single ? 0 : matches[0].i;
  if (single) yield { line: first.value.line, address: header[0] };
  for (const { line, fields } of records) yield { line, address: fields[index] ?? '' };
}

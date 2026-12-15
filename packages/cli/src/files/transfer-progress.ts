// The progress of uploads and downloads for a person, on stderr. In a terminal one line is rewritten; elsewhere (a
// log) a line is printed for each tenth of a file, so a log of a large file stays short.
import type { TransferEvent } from './files-api.js';

/** Where progress is written: a terminal or a log. */
export interface ProgressOutput {
  isTTY?: boolean;
  write(text: string): unknown;
}

const MIB = 1024 * 1024;
const TENTHS = 10;
const CLEAR_LINE = '\r\x1b[K';

const mib = (bytes: number): string => (bytes / MIB).toFixed(1);

type Amount = Extract<TransferEvent, { done: number }>;

const isAmount = (event: TransferEvent): event is Amount => 'done' in event;

const isOver = (event: TransferEvent): boolean => isAmount(event) && event.done === event.total;

const OTHER_TEXT = {
  checking: 'sent; waiting for the server to check the whole file',
  elsewhere: 'another upload of the same file is running; waiting for it',
} as const;

function textOf(event: TransferEvent): string {
  if (!isAmount(event)) return `${event.file}: ${OTHER_TEXT[event.state]}`;
  const verb = event.state === 'sending' ? 'sent' : 'received';
  return `${event.file}: ${mib(event.done)} of ${mib(event.total)} MiB ${verb}`;
}

/** What changes when a log gets its next line: the file, the state and, for an amount, its tenth. */
function stepOf(event: TransferEvent): string {
  const tenth = isAmount(event) ? Math.floor((event.done / event.total) * TENTHS) : '';
  return [event.file, event.state, tenth].join('\n');
}

/** Prints transfer events; `end` leaves the cursor on a new line before anything else is printed. */
export function transferProgress(output: ProgressOutput): { show(event: TransferEvent): void; end(): void } {
  let lastStep = '';
  let isLineOpen = false;

  function end(): void {
    if (isLineOpen) output.write('\n');
    isLineOpen = false;
  }

  function rewrite(event: TransferEvent): void {
    output.write(`${CLEAR_LINE}${textOf(event)}`);
    isLineOpen = true;
    if (isOver(event)) end();
  }

  function show(event: TransferEvent): void {
    if (output.isTTY === true) return rewrite(event);
    const step = stepOf(event);
    if (step !== lastStep) output.write(`${textOf(event)}\n`);
    lastStep = step;
  }

  return { show, end };
}

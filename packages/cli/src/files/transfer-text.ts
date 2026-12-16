// The words of a transfer (transfer-display.ts): one line that fits a terminal, and a plain line for a log.
import path from 'node:path';

import type { Amount, TransferEvent } from './transfer-event.js';

/** What is known of the transfer now. */
export interface TransferView {
  file: string;
  state: TransferEvent['state'];
  amount: Amount | null;
  /** Bytes per second over the last seconds; null: not known yet. */
  speed: number | null;
  /** How long this state lasts, in ms. */
  elapsedMs: number;
}

const UNITS = ['B', 'kB', 'MB', 'GB', 'TB'] as const;

/** The unit a number of bytes is readable in, as a power of 1000. */
function unitOf(bytes: number): number {
  const power = bytes < 1000 ? 0 : Math.floor(Math.log10(bytes) / 3);
  return Math.min(power, UNITS.length - 1);
}

const inUnit = (bytes: number, unit: number): string => (bytes / 1000 ** unit).toFixed(unit === 0 ? 0 : 1);

/** `31.5 MB`. */
export const sizeText = (bytes: number): string => `${inUnit(bytes, unitOf(bytes))} ${UNITS[unitOf(bytes)]}`;

/** `8 s`, `1 min 20 s`, `2 h 5 min`. */
export function durationText(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const isBytes = ({ state }: TransferView): boolean => state === 'sending' || state === 'receiving';

const percentText = ({ done, total }: Amount): string => `${Math.floor((done / total) * 100)}%`;

function amountText({ done, total }: Amount): string {
  const unit = unitOf(total);
  return `${inUnit(done, unit)} of ${inUnit(total, unit)} ${UNITS[unit]}`;
}

const speedText = ({ speed }: TransferView): string => (speed === null ? '' : `${sizeText(speed)}/s`);

function leftText({ amount, speed }: TransferView): string {
  if (amount === null || speed === null || speed < 1 || amount.done >= amount.total) return '';
  const seconds = Math.max(1, (amount.total - amount.done) / speed);
  return `${durationText(seconds * 1000)} left`;
}

const STATE_TEXT: Readonly<Record<TransferView['state'], string>> = {
  reading: 'reading',
  sending: 'sent',
  receiving: 'received',
  'checking-here': 'checking on this computer',
  checking: 'checking on the server',
  queued: 'stored; the server checks another file first',
  elsewhere: 'waiting for another upload of this file',
};

/** A plain line for a log: `content/a.mp3: 40%, 12.6 of 31.5 MB sent, 2.1 MB/s, 9 s left`. */
export function logLine(view: TransferView): string {
  const { amount, file, state, elapsedMs } = view;
  if (amount === null) return `${file}: ${STATE_TEXT[state]}, ${durationText(elapsedMs)}`;
  if (!isBytes(view)) return `${file}: ${STATE_TEXT[state]}, ${percentText(amount)}, ${durationText(elapsedMs)}`;
  const parts = [percentText(amount), `${amountText(amount)} ${STATE_TEXT[state]}`, speedText(view), leftText(view)];
  return `${file}: ${parts.filter((part) => part !== '').join(', ')}`;
}

/** East Asian wide forms, which take two columns in a terminal: the first and the last code point of each block. */
const WIDE_BLOCKS: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
];
const EMOJI = /\p{Extended_Pictographic}/u;
/** Combining marks take no column. */
const MARK = /\p{Mark}/u;
const CONTROL = /\p{Control}/gu;

function isWide(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return WIDE_BLOCKS.some(([first, last]) => code >= first && code <= last) || EMOJI.test(char);
}

function columnsOfChar(char: string): number {
  if (MARK.test(char)) return 0;
  return isWide(char) ? 2 : 1;
}

/** The columns a text takes in a terminal. */
export const columnsOf = (text: string): number =>
  [...text].reduce((sum, char) => sum + columnsOfChar(char), 0);

/** The text in at most `columns`: its end, where a file name differs, with `…` for what is left out. */
function endOf(text: string, columns: number): string {
  if (columnsOf(text) <= columns) return text;
  const kept: string[] = [];
  let left = columns - 1;
  for (const char of [...text].reverse()) {
    left -= columnsOfChar(char);
    if (left < 0) break;
    kept.unshift(char);
  }
  return `…${kept.join('')}`;
}

const BAR_COLUMNS = 20;

function barText({ done, total }: Amount): string {
  const full = Math.min(BAR_COLUMNS, Math.floor((done / total) * BAR_COLUMNS));
  return '█'.repeat(full) + '░'.repeat(BAR_COLUMNS - full);
}

/** What follows the name, the richest first: a narrow window gets a later one. */
function detailsOf(view: TransferView): string[][] {
  const { amount, state, elapsedMs } = view;
  const elapsed = durationText(elapsedMs);
  if (amount === null) return [[STATE_TEXT[state], elapsed], [elapsed]];
  const percent = percentText(amount).padStart(4);
  const bar = barText(amount);
  if (!isBytes(view)) return [[STATE_TEXT[state], bar, percent, elapsed], [STATE_TEXT[state], percent], [percent]];
  const [size, speed, left] = [amountText(amount), speedText(view), leftText(view)];
  return [
    [bar, percent, size, speed, left],
    [percent, size, speed, left],
    [percent, size, left],
    [percent, left],
    [percent],
  ];
}

const GAP = '  ';
/** A name shorter than this says too little: details are left out first. */
const SHORTEST_NAME = 12;

const joined = (details: readonly string[]): string => details.filter((each) => each !== '').join(GAP);

/** One line of at most `columns` columns: the file's name, and as much after it as fits. */
export function terminalLine(view: TransferView, columns: number): string {
  const name = path.basename(view.file).replace(CONTROL, '?');
  const needed = Math.min(columnsOf(name), SHORTEST_NAME) + GAP.length;
  const details = detailsOf(view).map(joined);
  const fitting = details.find((each) => needed + columnsOf(each) <= columns);
  if (fitting === undefined) return endOf(details.at(-1) ?? '', columns);
  return `${endOf(name, columns - GAP.length - columnsOf(fitting))}${GAP}${fitting}`;
}

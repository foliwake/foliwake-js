// The progress of uploads and downloads for a person, on stderr: of `foliwake asset` and `foliwake preview`. In a
// terminal one line is rewritten, at least once a second, and taken away when it is over. Elsewhere, and with --json,
// plain lines are printed, few of them however large the file is.
import { canDim } from '../render/problems.js';
import { onInterrupt } from './interrupt.js';
import type { Amount, TransferEvent } from './transfer-event.js';
import { type TransferView, durationText, logLine, sizeText, terminalLine } from './transfer-text.js';

/** Where progress is written: a terminal or a log. */
export interface ProgressOutput {
  isTTY?: boolean;
  columns?: number;
  write(text: string): unknown;
}

export interface DisplayOptions {
  output: ProgressOutput;
  /** Plain lines in a terminal too (--json). */
  plain?: boolean;
  env?: NodeJS.ProcessEnv;
  /** The clock, in ms (tests). */
  now?: () => number;
}

export const CLEAR_LINE = '\r\x1b[K';
export const DEFAULT_COLUMNS = 80;
const TICK_MS = 1000;
/** A terminal line is not rewritten more often than this. */
const REDRAW_MS = 100;
/** The speed is the one of the last seconds, known after the first of them. */
const SPEED_WINDOW_MS = 10_000;
const SPEED_AFTER_MS = 1000;
/** A log gets a line for each tenth of a file, at most one in this time: a fast transfer prints none. */
const LOG_GAP_MS = 2000;
/** A log that had no line for so long gets one all the same; the silence may then last twice as long. */
export const LOG_SILENCE_MS = 30_000;
export const LONGEST_SILENCE_MS = 5 * 60_000;

/** Whether a line can be rewritten there: a terminal that knows the control characters, and no plain lines asked. */
export const isLiveOutput = ({ output, plain = false, env = process.env }: DisplayOptions): boolean =>
  !plain && output.isTTY === true && env.TERM !== 'dumb';

interface Sample {
  at: number;
  done: number;
}

/** One state of one file: since when, what moved, and what a log was told. */
interface Phase {
  file: string;
  state: TransferEvent['state'];
  since: number;
  amount: Amount | null;
  samples: Sample[];
  drawnAt: number;
  loggedAt: number;
  loggedTenth: number;
  silenceMs: number;
}

const amountOf = (event: TransferEvent): Amount | null => {
  if ('done' in event) return { done: event.done, total: event.total };
  return 'progress' in event ? (event.progress ?? null) : null;
};

const tenthOf = (amount: Amount | null): number =>
  amount === null ? 0 : Math.floor((amount.done / amount.total) * 10);

/** Bytes per second since the oldest sample of the window, up to now: a stalled transfer gets slower. */
function speedOf({ samples }: Phase, now: number): number | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (first === undefined || last === undefined || now - first.at < SPEED_AFTER_MS) return null;
  return ((last.done - first.done) / (now - first.at)) * 1000;
}

function addSample(phase: Phase, done: number, now: number): void {
  const last = phase.samples.at(-1);
  if (last !== undefined && done < last.done) phase.samples = []; // a part is sent again
  phase.samples.push({ at: now, done });
  while (phase.samples.length > 2 && now - phase.samples[1]!.at >= SPEED_WINDOW_MS) phase.samples.shift();
}

const viewOf = (phase: Phase, now: number): TransferView => ({
  file: phase.file,
  state: phase.state,
  amount: phase.amount,
  speed: speedOf(phase, now),
  elapsedMs: now - phase.since,
});

/** The states in which the server has a part of the work, so that the next run goes on from there. */
const GOES_ON: readonly TransferEvent['state'][] = ['sending', 'checking', 'queued'];

/** What was transferred in all: for the line at the end. */
interface Total {
  files: Set<string>;
  bytes: number;
  since: number | null;
  verb: 'sent' | 'received';
}

const BAR = /[█░]+/;
const CYAN = '\x1b[36m';
const DEFAULT_COLOUR = '\x1b[39m';

export class TransferDisplay {
  private readonly output: ProgressOutput;
  private readonly isLive: boolean;
  private readonly isColoured: boolean;
  private readonly now: () => number;
  private readonly total: Total = { files: new Set(), bytes: 0, since: null, verb: 'sent' };
  private phase: Phase | null = null;
  private isLineOpen = false;
  private stopTicking: (() => void) | null = null;

  constructor({ output, plain = false, env = process.env, now = () => performance.now() }: DisplayOptions) {
    this.output = output;
    this.isLive = isLiveOutput({ output, plain, env });
    this.isColoured = canDim(output, env);
    this.now = now;
  }

  /** A transfer went on. */
  readonly show = (event: TransferEvent): void => {
    const now = this.now();
    const phase = this.phaseFor(event, now);
    phase.amount = amountOf(event);
    if ('done' in event) this.count(phase, event, now);
    this.refresh(phase, now);
    this.startTicking();
  };

  /** Takes the line away, before anything else is printed. */
  clear(): void {
    this.phase = null;
    this.stopTicking?.();
    this.stopTicking = null;
    this.eraseLine();
  }

  /** Everything is over: the line goes, and several files get a line of their sum. */
  finish(): void {
    this.clear();
    const { files, bytes, since, verb } = this.total;
    if (files.size < 2 || since === null) return;
    this.output.write(`${files.size} files, ${sizeText(bytes)} ${verb} in ${durationText(this.now() - since)}.\n`);
  }

  private phaseFor({ file, state }: TransferEvent, now: number): Phase {
    if (this.phase?.file === file && this.phase.state === state) return this.phase;
    const silenceMs = state === 'sending' || state === 'receiving' ? LOG_SILENCE_MS : LOG_GAP_MS;
    const logged = { loggedAt: now, loggedTenth: -1, silenceMs };
    this.phase = { file, state, since: now, amount: null, samples: [], drawnAt: -Infinity, ...logged };
    return this.phase;
  }

  private count(phase: Phase, { done, state, file }: Extract<TransferEvent, { done: number }>, now: number): void {
    const before = phase.samples.at(-1)?.done;
    addSample(phase, done, now);
    if (before === undefined) return;
    this.total.since ??= phase.since;
    this.total.files.add(file);
    this.total.bytes += done - before;
    this.total.verb = state === 'sending' ? 'sent' : 'received';
  }

  private refresh(phase: Phase, now: number): void {
    if (this.isLive) this.draw(phase, now);
    else this.logSparsely(phase, now);
  }

  private draw(phase: Phase, now: number): void {
    if (now - phase.drawnAt < REDRAW_MS) return;
    phase.drawnAt = now;
    // One column is left free: a full line makes some terminals begin the next one.
    const line = terminalLine(viewOf(phase, now), (this.output.columns || DEFAULT_COLUMNS) - 1);
    const coloured = this.isColoured ? line.replace(BAR, (bar) => `${CYAN}${bar}${DEFAULT_COLOUR}`) : line;
    this.output.write(`${CLEAR_LINE}${coloured}`);
    this.isLineOpen = true;
  }

  private logSparsely(phase: Phase, now: number): void {
    const tenth = tenthOf(phase.amount);
    if (phase.loggedTenth < 0) phase.loggedTenth = tenth;
    const quietMs = now - phase.loggedAt;
    const isSilent = quietMs >= phase.silenceMs;
    if (!isSilent && (tenth <= phase.loggedTenth || quietMs < LOG_GAP_MS)) return;
    if (isSilent) phase.silenceMs = Math.min(Math.max(phase.silenceMs * 2, LOG_SILENCE_MS), LONGEST_SILENCE_MS);
    phase.loggedAt = now;
    phase.loggedTenth = tenth;
    this.output.write(`${logLine(viewOf(phase, now))}\n`);
  }

  private startTicking(): void {
    if (this.stopTicking !== null) return;
    const timer = setInterval(() => this.phase && this.refresh(this.phase, this.now()), TICK_MS);
    timer.unref();
    const release = onInterrupt(() => this.sayStopped());
    this.stopTicking = () => {
      clearInterval(timer);
      release();
    };
  }

  /** Ctrl-C: the line goes, so the shell's prompt starts on a line of its own. */
  private sayStopped(): void {
    const isUpload = this.phase !== null && GOES_ON.includes(this.phase.state);
    this.eraseLine();
    this.output.write(isUpload ? 'Stopped. The same command goes on from here.\n' : 'Stopped.\n');
  }

  private eraseLine(): void {
    if (this.isLineOpen) this.output.write(CLEAR_LINE);
    this.isLineOpen = false;
  }
}

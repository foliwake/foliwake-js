// A named step of a `docker` command: what is done is said before it starts, and a step that lasts shows that it is
// alive. In a terminal one line counts the seconds, or docker draws its own progress under the name. Elsewhere, and
// with --json, plain lines are printed before, after and, rarely, during the step. Everything goes to stderr.
import { onInterrupt } from '../files/interrupt.js';
import {
  CLEAR_LINE,
  DEFAULT_COLUMNS,
  LOG_SILENCE_MS,
  LONGEST_SILENCE_MS,
  isLiveOutput,
} from '../files/transfer-display.js';
import { columnsOf, durationText } from '../files/transfer-text.js';
import type { DockerContext } from './context.js';
import { printable } from './runner.js';

export interface StepWords {
  /** `Starting foliwake`: printed before the work. */
  doing: string;
  /** `Started foliwake`: printed after it, with the time it took. Without it, what the command prints next says it. */
  done?: string;
  /** What a person who presses Ctrl-C during this step has to know. */
  stopped?: string;
  /** Docker draws its own progress in the terminal, so no line of ours is rewritten there. */
  isDrawnByDocker?: boolean;
}

/** How a step is shown while it runs. */
interface StepView {
  start(): void;
  /** Called every second. */
  tick(elapsedMs: number): void;
  /** The step is over: `line` stays, or nothing does. */
  end(line: string | null): void;
}

const TICK_MS = 1000;

/** Whether a line can be rewritten, by us or by docker. */
export const isTerminal = ({ progress, env }: DockerContext): boolean =>
  progress !== undefined && isLiveOutput({ ...progress, env });

/** ` in 12 s`; nothing for a step that took no time worth naming. */
const timeTaken = (elapsedMs: number): string => (elapsedMs < TICK_MS ? '' : ` in ${durationText(elapsedMs)}`);

/** The start of the text in at most `columns`. */
function startOf(text: string, columns: number): string {
  if (columnsOf(text) <= columns) return text;
  let kept = '';
  for (const char of text) {
    if (columnsOf(kept + char) >= columns) break;
    kept += char;
  }
  return `${kept}…`;
}

/** One line that is rewritten with the elapsed time, and goes at the end. */
function liveView({ output }: NonNullable<DockerContext['progress']>, doing: string): StepView {
  const draw = (elapsedMs: number): void => {
    const elapsed = elapsedMs < TICK_MS ? ' …' : ` … ${durationText(elapsedMs)}`;
    // One column is left free: a full line makes some terminals begin the next one.
    const columns = (output.columns || DEFAULT_COLUMNS) - 1 - columnsOf(elapsed);
    output.write(`${CLEAR_LINE}${startOf(doing, columns)}${elapsed}`);
  };
  return {
    start: () => draw(0),
    tick: draw,
    end: (line) => void output.write(line === null ? CLEAR_LINE : `${CLEAR_LINE}${line}\n`),
  };
}

/** Lines that stay. A long step gets one more after 30 seconds, then after twice the time, at most 5 minutes. */
function lineView(ctx: DockerContext, { doing, isDrawnByDocker }: StepWords): StepView {
  const isSilent = isDrawnByDocker === true && isTerminal(ctx);
  let silenceMs = LOG_SILENCE_MS;
  let saidAt = 0;
  return {
    start: () => ctx.err(`${doing} …`),
    tick: (elapsedMs) => {
      if (isSilent || elapsedMs - saidAt < silenceMs) return;
      silenceMs = Math.min(silenceMs * 2, LONGEST_SILENCE_MS);
      saidAt = elapsedMs;
      ctx.err(`${doing} … ${durationText(elapsedMs)}`);
    },
    end: (line) => void (line !== null && ctx.err(line)),
  };
}

function viewOf(ctx: DockerContext, words: StepWords): StepView {
  if (ctx.progress === undefined || !isTerminal(ctx) || words.isDrawnByDocker) return lineView(ctx, words);
  return liveView(ctx.progress, words.doing);
}

/** The words without control characters: they can hold what somebody typed or what Docker reports. */
const shown = (words: StepWords): StepWords => ({
  ...words,
  doing: printable(words.doing),
  done: words.done && printable(words.done),
});

const stoppedLine = ({ doing, stopped }: StepWords): string => `${doing}: stopped.${stopped ? ` ${stopped}` : ''}`;

/**
 * Runs `work` as a named step. A failure is the caller's to report. Ctrl-C and SIGTERM end the docker process that got
 * `signal`, then the step's line; what else has to be undone is registered by the callers and comes after it.
 */
export async function step<T>(
  ctx: DockerContext,
  given: StepWords,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const words = shown(given);
  const view = viewOf(ctx, words);
  const now = ctx.progress?.now ?? (() => performance.now());
  const since = now();
  const elapsedMs = (): number => now() - since;
  view.start();
  const timer = setInterval(() => view.tick(elapsedMs()), TICK_MS);
  const abort = new AbortController();
  const release = onInterrupt(() => {
    abort.abort();
    view.end(stoppedLine(words));
  });
  try {
    const result = await work(abort.signal);
    view.end(words.done === undefined ? null : `${words.done}${timeTaken(elapsedMs())}.`);
    return result;
  } catch (error) {
    view.end(`${words.doing}: failed${elapsedMs() < TICK_MS ? '' : ` after ${durationText(elapsedMs())}`}.`);
    throw error;
  } finally {
    clearInterval(timer);
    release();
  }
}

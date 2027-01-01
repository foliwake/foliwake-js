// Whether anybody has the page open, by the connections that the page holds: the review ends some time after the last
// one was closed. The time is long enough to load the page again, or to open a tab that was closed by mistake.
export interface PresenceTimes {
  /** From the start until somebody opened the page. */
  openMs: number;
  /** After the page was closed. */
  closedMs: number;
}

export const PRESENCE_TIMES: PresenceTimes = { openMs: 30 * 60_000, closedMs: 5 * 60_000 };

export class Presence {
  private count = 0;
  private timer: NodeJS.Timeout | undefined;
  private isOver = false;

  constructor(
    private readonly times: PresenceTimes,
    private readonly onEnd: (why: 'never-opened' | 'closed') => void,
  ) {}

  start(): void {
    this.timer = setTimeout(() => this.onEnd('never-opened'), this.times.openMs);
  }

  came(): void {
    this.count += 1;
    clearTimeout(this.timer);
  }

  left(): void {
    this.count -= 1;
    if (this.count > 0 || this.isOver) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.onEnd('closed'), this.times.closedMs);
  }

  /** The review ended otherwise: no page that is left now is waited for. */
  stop(): void {
    this.isOver = true;
    clearTimeout(this.timer);
  }
}

// The time a client waits for the server: one elapsed-time limit for a whole waiting phase (a check of a file, a busy
// server, another caller's upload), however many questions and pauses the phase has. The time that sending a file
// takes is no waiting: the phase ends when the server takes bytes (`restart`).

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Wait {
  /** What the phase took before its clock was stopped last. */
  private spentMs = 0;
  private runningSince: number | null = null;

  constructor(private readonly limitMs: number) {}

  /** Whether the phase has begun. */
  get isRunning(): boolean {
    return this.runningSince !== null;
  }

  /** The phase begins now, unless it runs already. */
  begin(): void {
    this.runningSince ??= performance.now();
  }

  /** The server went on: the next wait is a phase of its own. */
  restart(): void {
    this.spentMs = 0;
    this.runningSince = null;
  }

  /** Stops the clock of a running phase while bytes are sent; the returned function lets it go on. */
  stopClock(): () => void {
    if (this.runningSince === null) return () => undefined;
    this.spentMs += performance.now() - this.runningSince;
    this.runningSince = null;
    return () => this.begin();
  }

  /** What is left of the phase, in ms; the whole limit before it began. */
  left(): number {
    const runningMs = this.runningSince === null ? 0 : performance.now() - this.runningSince;
    return Math.max(0, this.limitMs - this.spentMs - runningMs);
  }

  /** Pauses at most as long as the phase may still take; false when its time is over. */
  async pause(ms: number): Promise<boolean> {
    this.begin();
    await sleep(Math.ceil(Math.min(ms, this.left())));
    return this.left() > 0;
  }
}

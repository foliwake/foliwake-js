// The time a client waits for the server: one elapsed-time limit for a whole waiting phase (a check of a file, a busy
// server, another caller's upload), however many questions and pauses the phase has. The time that sending a file
// takes is no waiting: the phase ends when the server takes bytes (`restart`).

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Wait {
  private startedAt: number | null = null;

  constructor(private readonly limitMs: number) {}

  /** The phase begins now, unless it runs already. */
  begin(): void {
    this.startedAt ??= performance.now();
  }

  /** The server went on: the next wait is a phase of its own. */
  restart(): void {
    this.startedAt = null;
  }

  /** What is left of the phase, in ms; the whole limit before it began. */
  left(): number {
    if (this.startedAt === null) return this.limitMs;
    return Math.max(0, this.limitMs - (performance.now() - this.startedAt));
  }

  /** Pauses at most as long as the phase may still take; false when its time is over. */
  async pause(ms: number): Promise<boolean> {
    this.begin();
    await sleep(Math.min(ms, this.left()));
    return this.left() > 0;
  }
}

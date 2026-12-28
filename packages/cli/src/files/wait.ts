// The time a client waits for the server: one elapsed-time limit for a whole waiting phase (a check of a file, a busy
// server, another caller's upload), however many questions and pauses the phase has. The clock of an upload runs from
// its first question on; only bytes that the server took start it again. It stands still while bytes leave.

/** Rejects when `signal` ends it; its timer then keeps no process alive. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal!.reason as Error);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** The time since the last progress. */
class Clock {
  /** What passed before the clock was stopped last. */
  spentMs = 0;
  runningSince: number | null = null;
  /** How far another caller's upload of the file was at most. */
  furthest = 0;

  elapsed(): number {
    return this.spentMs + (this.runningSince === null ? 0 : performance.now() - this.runningSince);
  }
}

export class Wait {
  /** `clock`: that of another wait of the same upload, which has a limit of its own. */
  constructor(
    private readonly limitMs: number,
    private readonly clock = new Clock(),
  ) {}

  /** Another limit on the same running clock. */
  withLimit(limitMs: number): Wait {
    return new Wait(limitMs, this.clock);
  }

  /** The clock runs from now on, unless it runs already. */
  begin(): void {
    this.clock.runningSince ??= performance.now();
  }

  /** The server took bytes: the clock starts again. */
  restart(): void {
    this.clock.spentMs = 0;
    this.clock.runningSince = performance.now();
  }

  /** Another caller's upload is so far now: further than ever before means that the server took bytes of the file. */
  sawOthersAt(received: number): void {
    if (received <= this.clock.furthest) return;
    this.clock.furthest = received;
    this.restart();
  }

  /** Stops a running clock while bytes are sent; the returned function lets it go on. */
  stopClock(): () => void {
    if (this.clock.runningSince === null) return () => undefined;
    this.clock.spentMs = this.clock.elapsed();
    this.clock.runningSince = null;
    return () => this.begin();
  }

  /** What is left of the phase, in ms; the whole limit before it began. */
  left(): number {
    return Math.max(0, this.limitMs - this.clock.elapsed());
  }

  /** Pauses at most as long as the phase may still take; false when its time is over. Throws when `signal` ends it. */
  async pause(ms: number, signal?: AbortSignal): Promise<boolean> {
    this.begin();
    await sleep(Math.ceil(Math.min(ms, this.left())), signal);
    return this.left() > 0;
  }
}

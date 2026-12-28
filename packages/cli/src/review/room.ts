// How much of the pictures is in memory at once while they are on their way to the page.
interface Limits {
  atOnce: number;
  /** Together; a single larger file still gets its turn, alone. */
  bytes: number;
}

export const ROOM: Limits = { atOnce: 4, bytes: 128 * 1024 * 1024 };

interface Waiting {
  bytes: number;
  enter: () => void;
}

export class Room {
  private inside = 0;
  private bytes = 0;
  private readonly waiting: Waiting[] = [];

  constructor(private readonly limits: Limits = ROOM) {}

  /** Runs `work` on a file of so many bytes once there is room for it, in the order they came. */
  async use<T>(bytes: number, work: () => Promise<T>): Promise<T> {
    await new Promise<void>((enter) => {
      this.waiting.push({ bytes, enter });
      this.letIn();
    });
    try {
      return await work();
    } finally {
      this.inside -= 1;
      this.bytes -= bytes;
      this.letIn();
    }
  }

  private letIn(): void {
    for (let next = this.waiting[0]; next !== undefined && this.fits(next); next = this.waiting[0]) {
      this.waiting.shift();
      this.inside += 1;
      this.bytes += next.bytes;
      next.enter();
    }
  }

  private fits({ bytes }: Waiting): boolean {
    if (this.inside === 0) return true;
    return this.inside < this.limits.atOnce && this.bytes + bytes <= this.limits.bytes;
  }
}

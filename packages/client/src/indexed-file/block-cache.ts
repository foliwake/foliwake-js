// Parsed blocks and index pages, the least recently used ones dropped first. Bounded by their number and by the
// memory they are estimated to take.

interface Entry {
  value: object;
  bytes: number;
}

export class BlockCache {
  private readonly entries = new Map<number, Entry>();
  private bytes = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
  ) {}

  has(id: number): boolean {
    return this.entries.has(id);
  }

  get(id: number): object | undefined {
    const entry = this.entries.get(id);
    if (entry === undefined) return undefined;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return entry.value;
  }

  /** Keeps a value, unless it alone would pass the memory bound (it is then read again when it is needed). */
  put(id: number, value: object, bytes: number): void {
    this.drop(id);
    if (bytes > this.maxBytes) return;
    this.entries.set(id, { value, bytes });
    this.bytes += bytes;
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries && this.bytes <= this.maxBytes) return;
      this.drop(oldest);
    }
  }

  private drop(id: number): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    this.entries.delete(id);
    this.bytes -= entry.bytes;
  }
}

// A small table on disk that one process holds at a time. The lock is the operating system's, by way of SQLite: it ends
// with the process, however that ends, so there is no stale lock to judge. What was put is there after a crash too.
import type { DatabaseSync } from 'node:sqlite';

/** Loaded without Node's note that the module is experimental, which would stand in the output of a command. */
async function sqlite(): Promise<typeof import('node:sqlite')> {
  const { emitWarning } = process;
  process.emitWarning = () => undefined;
  try {
    return await import('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}

/** The files of a table, for whoever lists or removes them: the second is SQLite's own. */
export const tableFiles = (file: string): string[] => [file, `${file}-journal`];

/** Texts by key. */
export class LockedFile {
  private constructor(private readonly db: DatabaseSync) {}

  /** Null: another process has it. The file is made when it is not there. */
  static async open(file: string): Promise<LockedFile | null> {
    const { DatabaseSync } = await sqlite();
    const db = new DatabaseSync(file);
    try {
      db.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
      db.exec('CREATE TABLE IF NOT EXISTS entry (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      return new LockedFile(db);
    } catch (error) {
      db.close();
      if ((error as { errcode?: number }).errcode === 5) return null; // SQLITE_BUSY
      throw error;
    }
  }

  get(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM entry WHERE key = ?').get(key);
    return row === undefined ? null : String(row.value);
  }

  entries(): [string, string][] {
    const rows = this.db.prepare('SELECT key, value FROM entry').all();
    return rows.map(({ key, value }) => [String(key), String(value)]);
  }

  put(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO entry VALUES (?, ?)').run(key, value);
  }

  close(): void {
    this.db.close();
  }
}

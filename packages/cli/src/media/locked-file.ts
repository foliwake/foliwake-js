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

/** SQLite's codes. */
const [NO_TABLE, BUSY, NO_DATABASE] = [1, 5, 26];
/** The process that wrote last was killed: its half change has to be undone first, which reading alone may not. */
const HALF_CHANGE = 776;

const LOCK = 'PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;';
const READ = 'SELECT key, value FROM entry LIMIT 1';
const TABLE = 'CREATE TABLE IF NOT EXISTS entry (key TEXT PRIMARY KEY, value TEXT NOT NULL);';

/** Texts by key. */
export class LockedFile {
  private constructor(private readonly db: DatabaseSync) {}

  /**
   * `make`: make the table when it is not there. Without it a file that is no such table is `foreign`, and nothing is
   * written to it. `busy`: another process has it.
   */
  static async open(file: string, { make }: { make: boolean }): Promise<LockedFile | 'busy' | 'foreign'> {
    const { DatabaseSync } = await sqlite();
    const opened = (readOnly: boolean, sql: string): DatabaseSync => {
      const db = new DatabaseSync(file, { readOnly });
      try {
        db.exec(sql);
        return db;
      } catch (error) {
        db.close();
        throw error;
      }
    };
    const requireTable = (): void => {
      try {
        opened(true, READ).close();
      } catch (error) {
        if ((error as { errcode?: number }).errcode !== HALF_CHANGE) throw error;
        opened(false, READ).close();
      }
    };
    try {
      if (!make) requireTable(); // the lock alone writes to an empty file
      return new LockedFile(opened(false, make ? LOCK + TABLE : LOCK));
    } catch (error) {
      const { errcode } = error as { errcode?: number };
      if (errcode === BUSY) return 'busy';
      if (!make && (errcode === NO_TABLE || errcode === NO_DATABASE)) return 'foreign';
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

  clear(): void {
    this.db.exec('DELETE FROM entry');
  }

  close(): void {
    this.db.close();
  }
}

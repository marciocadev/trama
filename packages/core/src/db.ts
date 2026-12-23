import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.ts";

export type Db = DatabaseSync;

const BUSY_TIMEOUT = 5000;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  try {
    // Hooks, the MCP server and the engine write from separate processes.
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT}; PRAGMA foreign_keys = ON;`);
    useWal(db);
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** SQLite fails at once, whatever `busy_timeout` says, when two processes turn WAL on together. */
function useWal(db: Db): void {
  const end = Date.now() + BUSY_TIMEOUT;
  while (true) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() > end) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function isBusy(error: unknown): boolean {
  // The low byte is SQLITE_BUSY; the others say why it was busy.
  return error instanceof Error && "errcode" in error && (Number(error.errcode) & 0xff) === 5;
}

const inTransaction = new WeakSet<Db>();

/** Runs `work` in a write transaction and rolls back if it throws. Inner calls join the outer one. */
export function transaction<T>(db: Db, work: () => T): T {
  if (inTransaction.has(db)) return work();
  db.exec("BEGIN IMMEDIATE");
  inTransaction.add(db);
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    inTransaction.delete(db);
  }
}

/** Changes when another connection, in this or another process, writes to the database. */
export function dataVersion(db: Db): number {
  return Number(db.prepare("PRAGMA data_version").get()?.data_version);
}

function migrate(db: Db): void {
  if (schemaVersion(db) === MIGRATIONS.length) return;
  transaction(db, () => {
    // Read again under the write lock: another process may have migrated first.
    const version = schemaVersion(db);
    if (version > MIGRATIONS.length) {
      throw new Error("This project was opened by a newer version of Trama. Update Trama.");
    }
    for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

function schemaVersion(db: Db): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
}

import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS } from "./migrations.ts";

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  try {
    // Hooks, the MCP server and the engine write from separate processes.
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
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

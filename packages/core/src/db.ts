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

/** Runs `work` in a write transaction and rolls back if it throws. */
export function transaction<T>(db: Db, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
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

import "server-only";
import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { migrations } from "./migrations";
import { seedSettings } from "./seed";
import { maybePrune } from "./retention";
import { encodeRow } from "./rows";

type DB = Database.Database;

// One connection per server process (kept on globalThis so dev hot-reloads reuse it).
const globalForDb = globalThis as unknown as { leadScoutDb?: DB };

export function databasePath(): string {
  return process.env.DATABASE_PATH || path.join(process.cwd(), "data", "leadscout.db");
}

/** The local SQLite database, created, migrated and seeded on first use. */
export function db(): DB {
  if (!globalForDb.leadScoutDb) {
    const file = databasePath();
    mkdirSync(path.dirname(file), { recursive: true });
    const database = new Database(file);
    database.pragma("journal_mode = WAL"); // lets the scanner and the dashboard read/write concurrently
    database.pragma("busy_timeout = 5000");
    migrate(database);
    seed(database);
    globalForDb.leadScoutDb = database;
  }
  maybePrune(globalForDb.leadScoutDb);
  return globalForDb.leadScoutDb;
}

function migrate(database: DB) {
  database.exec(`create table if not exists schema_migrations (
    id integer primary key, name text not null, applied_at text not null
  )`);
  const applied = new Set(
    database.prepare("select id from schema_migrations").all().map((row) => (row as { id: number }).id),
  );
  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;
    database.transaction(() => {
      database.exec(migration.sql);
      database
        .prepare("insert into schema_migrations (id, name, applied_at) values (?, ?, ?)")
        .run(migration.id, migration.name, new Date().toISOString());
    })();
  }
}

function seed(database: DB) {
  if (database.prepare("select 1 from business_settings where id = 1").get()) return;
  const row = encodeRow({ id: 1, ...seedSettings });
  const columns = Object.keys(row);
  database
    .prepare(`insert into business_settings (${columns.join(", ")}) values (${columns.map((c) => `@${c}`).join(", ")})`)
    .run(row);
}

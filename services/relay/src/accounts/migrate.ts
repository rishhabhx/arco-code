/**
 * the accounts' tables, made by the SQL files in services/relay/migrations: on Cloudflare `wrangler d1 migrations
 * apply` runs them; the Bun relay runs them here, keeping the same record wrangler keeps (d1_migrations), so the two
 * always have the same tables. scripts/migration.ts writes the next file when the accounts' setup changes.
 */
import type { Database } from "bun:sqlite"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const MIGRATIONS = fileURLToPath(new URL("../../migrations/", import.meta.url))

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((f) => /^\d{4}_[\w-]+\.sql$/.test(f))
    .sort()
}

/** runs the migrations this database hasn't had yet; returns their names. */
export function migrate(db: Database): string[] {
  // D1 always checks foreign keys; so does this.
  db.run("PRAGMA foreign_keys = ON")
  db.run(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)",
  )
  const done = new Set(
    db
      .query<{ name: string }, []>("SELECT name FROM d1_migrations")
      .all()
      .map((r) => r.name),
  )
  const ran: string[] = []
  for (const name of migrationFiles()) {
    if (done.has(name)) continue
    db.transaction(() => {
      db.run(readFileSync(`${MIGRATIONS}${name}`, "utf8"))
      db.run("INSERT INTO d1_migrations (name) VALUES (?)", [name])
    })()
    ran.push(name)
  }
  return ran
}

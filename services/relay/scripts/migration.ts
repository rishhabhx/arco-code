/**
 * writes the next migration: the SQL that takes the tables the migrations so far make to the tables the accounts'
 * setup (src/accounts/options.ts) needs. run after changing that setup: bun run --cwd services/relay migration <name>
 */
import { Database } from "bun:sqlite"
import { writeFileSync } from "node:fs"
import { getMigrations } from "better-auth/db/migration"
import { MIGRATIONS, migrate, migrationFiles } from "../src/accounts/migrate.ts"
import { authOptions } from "../src/accounts/options.ts"

const name = (process.argv[2] ?? "").replace(/[^\w-]+/g, "_")
if (!name) {
  console.error("name the migration: bun run --cwd services/relay migration <name>")
  process.exit(2)
}
const db = new Database(":memory:")
migrate(db)
const { toBeCreated, toBeAdded, compileMigrations } = await getMigrations(
  authOptions(db, {
    baseURL: "http://127.0.0.1",
    secret: "s".repeat(32),
    github: { clientId: "-", clientSecret: "-" },
  }),
)
if (toBeCreated.length === 0 && toBeAdded.length === 0) {
  console.error("the tables already match: no migration needed")
  process.exit(0)
}
const sql = (await compileMigrations()).trim()
const n = String(migrationFiles().length + 1).padStart(4, "0")
const file = `${MIGRATIONS}${n}_${name}.sql`
writeFileSync(file, `${sql}\n`)
console.log(file)
